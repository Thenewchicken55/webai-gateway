import { chromium, type BrowserContext, type Page } from 'playwright';
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { config, providerConfig } from '../config.js';
import { logEvent } from '../log.js';
import { resolveProvider, type ProviderConfig, type ProviderId } from '../providers.js';

/**
 * One persistent profile per provider and account (profiles used to be shared).
 * Profiles keep accounts isolated, allow per-site headless overrides, and let
 * two providers (or two accounts) run at the same time.
 */
const contexts = new Map<string, Promise<BrowserContext>>();
const requestCounts = new Map<string, number>();
/** Guards the close listener: a deliberate release must not clear a newer context. */
const epochs = new Map<string, number>();
/** Pages owned by conversations; the shared page must never navigate them away. */
const reservedPages = new Set<Page>();

/** `x-profile` values are client input, so keep only safe characters. */
export function sanitizeProfile(value?: string): string {
  const cleaned = value
    ?.trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 32);
  return cleaned || 'default';
}

const contextKey = (id: ProviderId, profile = 'default') => `${id}::${sanitizeProfile(profile)}`;

/** Directory name inside PROFILE_DIR; `default` keeps the historical layout. */
export function profileDirName(id: ProviderId, profile = 'default'): string {
  const name = sanitizeProfile(profile);
  return name === 'default' ? id : `${id}@${name}`;
}

export function findBrowser(): string | undefined {
  if (config.executablePath) {
    if (!existsSync(config.executablePath))
      throw new Error(`BROWSER_EXECUTABLE_PATH does not exist: ${config.executablePath}`);
    return config.executablePath;
  }
  const home = process.env.HOME ?? '';
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    path.join(home, 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
    '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
  ];
  return candidates.find((candidate) => existsSync(candidate));
}

export function providerProfileDir(id: ProviderId, profile = 'default'): string {
  const dir = path.join(config.profileDir, profileDirName(id, profile));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(config.profileDir, 0o700);
    chmodSync(dir, 0o700);
  } catch {
    /* best effort: Windows and some filesystems ignore modes */
  }
  return dir;
}

async function launch(id: ProviderId, profile: string, epoch: number): Promise<BrowserContext> {
  const key = contextKey(id, profile);
  const executablePath = findBrowser();
  try {
    const context = await chromium.launchPersistentContext(providerProfileDir(id, profile), {
      headless: providerConfig(id).headless,
      ...(executablePath ? { executablePath } : {}),
      viewport: { width: 1280, height: 900 },
    });
    // A crash closes the context without our asking; forget it so the next
    // request relaunches instead of reusing a dead browser.
    context.on('close', () => {
      if (epochs.get(key) !== epoch) return;
      contexts.delete(key);
      requestCounts.delete(key);
    });
    return context;
  } catch (error) {
    const full = error instanceof Error ? error.message : String(error);
    logEvent({
      event: 'browser_launch_failed',
      site: id,
      profile,
      executable: executablePath ?? 'bundled',
      detail: full.replace(/ --[\w-]+(=\S*)?/g, '').slice(0, 1_500),
    });
    throw new Error(`${full.split('\n')[0]}. ${launchHint(full)}`);
  }
}

/** Turns Playwright's launch failures into the step that usually fixes them. */
export function launchHint(message: string): string {
  if (/ProcessSingleton|SingletonLock|profile.*in use|user data directory is already in use/i.test(message))
    return 'The profile is open in another window (a `bun run login` window or another gateway); close it and retry.';
  if (/Missing X server|\$DISPLAY|cannot open display/i.test(message))
    return 'No display for a visible browser; set HEADLESS=true.';
  if (/Executable doesn't exist|ENOENT|not found/i.test(message))
    return 'Install Chrome/Chromium, run `bun run install-browser`, or set BROWSER_EXECUTABLE_PATH to its executable.';
  return 'Install Chrome/Chromium, or set BROWSER_EXECUTABLE_PATH to its executable.';
}

export function getContext(id: ProviderId, profile = 'default'): Promise<BrowserContext> {
  const key = contextKey(id, profile);
  let promise = contexts.get(key);
  if (!promise) {
    const epoch = (epochs.get(key) ?? 0) + 1;
    epochs.set(key, epoch);
    requestCounts.set(key, 0);
    promise = launch(id, profile, epoch);
    contexts.set(key, promise);
    promise.catch(() => {
      if (epochs.get(key) === epoch) {
        contexts.delete(key);
        requestCounts.delete(key);
      }
    });
  }
  return promise;
}

/** Counts a request served by this profile (used for periodic recycling). */
export function noteRequest(id: ProviderId, profile = 'default'): number {
  const key = contextKey(id, profile);
  const count = (requestCounts.get(key) ?? 0) + 1;
  requestCounts.set(key, count);
  return count;
}

export function shouldRecycle(
  id: ProviderId,
  profile = 'default',
  limit = providerConfig(id).maxRequestsPerBrowser,
): boolean {
  return limit > 0 && (requestCounts.get(contextKey(id, profile)) ?? 0) >= limit;
}

export async function getPage(id: ProviderId, profile = 'default'): Promise<Page> {
  const context = await getContext(id, profile);
  const pages = context.pages().filter((page) => !page.isClosed() && !reservedPages.has(page));
  const page = pages[0] ?? (await context.newPage());
  for (const extra of pages.slice(1)) await extra.close().catch(() => undefined);
  return page;
}

/** A fresh, unpinned tab (conversation affinity keeps it open across turns). */
export async function newPage(id: ProviderId, profile = 'default'): Promise<Page> {
  const context = await getContext(id, profile);
  return context.newPage();
}

export function reservePage(page: Page): void {
  reservedPages.add(page);
}

export function unreservePage(page: Page): void {
  reservedPages.delete(page);
}

/** The page only if a browser is already running (used for failure artifacts). */
export async function peekPage(id: ProviderId, profile = 'default'): Promise<Page | undefined> {
  const promise = contexts.get(contextKey(id, profile));
  if (!promise) return undefined;
  try {
    const context = await promise;
    return context.pages().find((page) => !page.isClosed());
  } catch {
    return undefined;
  }
}

export function isBrowserOpen(id: ProviderId, profile = 'default'): boolean {
  return contexts.has(contextKey(id, profile));
}

async function releaseKey(key: string): Promise<void> {
  const promise = contexts.get(key);
  if (!promise) return;
  contexts.delete(key);
  requestCounts.delete(key);
  // Bump the epoch so the context's own close listener ignores this release.
  epochs.set(key, (epochs.get(key) ?? 0) + 1);
  try {
    const context = await promise;
    await context.close();
  } catch {
    /* already gone */
  }
}

/** Close one account's browser so its profile is no longer locked. */
export async function releaseBrowser(id: ProviderId, profile = 'default'): Promise<void> {
  await releaseKey(contextKey(id, profile));
}

/** Close every account of a provider (used before `login` and debug release). */
export async function releaseProvider(id: ProviderId): Promise<void> {
  const prefix = `${id}::`;
  await Promise.all([...contexts.keys()].filter((key) => key.startsWith(prefix)).map((key) => releaseKey(key)));
}

export async function closeAll(): Promise<void> {
  await Promise.all([...contexts.keys()].map((key) => releaseKey(key)));
}

const waitForEnterOrClose = (context: BrowserContext) =>
  new Promise<'entered' | 'closed'>((resolve) => {
    if (!process.stdin.isTTY) return resolve('entered');
    const finish = (value: 'entered' | 'closed') => {
      process.stdin.off('data', onData);
      resolve(value);
    };
    const onData = () => finish('entered');
    process.stdin.once('data', onData);
    process.stdin.resume();
    context.once('close', () => finish('closed'));
  });

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const firstLine = (error: unknown): string => (error instanceof Error ? error.message : String(error)).split('\n')[0];
const SIGN_IN_TITLE = /\b(sign|log)[\s-]?in\b/i;

export type LoginSignals = {
  url: string;
  title: string;
  inputVisible: boolean;
  loggedInVisible: boolean;
  loggedOutVisible: boolean;
};

/**
 * Classifies the profile after the login window closes. Kept pure so the
 * sign-in-wall rules are testable without a browser: a title like "Copilot |
 * Sign in" or a visible login link means the session was not saved, while a
 * composer or account menu proves it was.
 */
export function loginPageState(provider: ProviderConfig, signals: LoginSignals): 'ok' | 'login-wall' | 'pending' {
  if (provider.loginUrlPatterns.some((pattern) => new RegExp(pattern, 'i').test(signals.url))) return 'login-wall';
  // An account menu is definitive; a tab title or a stray sign-in link can lag.
  if (signals.loggedInVisible) return 'ok';
  if (signals.loggedOutVisible) return 'login-wall';
  if (SIGN_IN_TITLE.test(signals.title)) return 'login-wall';
  if (signals.inputVisible) return 'ok';
  return 'pending';
}

async function anyVisible(page: Page, selectors: string[]): Promise<boolean> {
  for (const selector of selectors) {
    if (
      await page
        .locator(selector)
        .first()
        .isVisible()
        .catch(() => false)
    )
      return true;
  }
  return false;
}

export type LoginCheck = { ok: true } | { ok: false; retry: boolean; detail: string };

function loginDetail(signals: LoginSignals): string {
  if (signals.loggedOutVisible) return `the sign-in wall is still visible at ${signals.url}`;
  const title = signals.title ? ` (title: ${JSON.stringify(signals.title)})` : '';
  return `the page is a sign-in page at ${signals.url}${title}`;
}

/**
 * Waits for a composer or account menu. Sign-in redirects get a short grace
 * period first, because the title can still say "Sign in" while the app loads.
 */
export async function waitForLogin(
  page: Page,
  provider: ProviderConfig,
  waitMs = 20_000,
  graceMs = 2_000,
): Promise<LoginCheck> {
  const startedAt = Date.now();
  const deadline = startedAt + waitMs;
  while (Date.now() < deadline) {
    const signals: LoginSignals = {
      url: page.url(),
      title: await page.title().catch(() => ''),
      inputVisible: await anyVisible(page, provider.selectors.input),
      loggedInVisible: await anyVisible(page, provider.selectors.loggedIn),
      loggedOutVisible: await anyVisible(page, provider.selectors.loggedOut),
    };
    const state = loginPageState(provider, signals);
    if (state === 'ok') return { ok: true };
    if (state === 'login-wall' && Date.now() - startedAt >= graceMs) {
      return { ok: false, retry: false, detail: loginDetail(signals) };
    }
    await sleep(500);
  }
  return {
    ok: false,
    retry: false,
    detail: `no composer or account menu appeared within ${Math.round(waitMs / 1000)}s at ${page.url()}`,
  };
}

/** Reopens the saved profile and checks it is actually signed in. */
async function verifySavedSession(
  provider: ProviderConfig,
  profile: string,
  executable: string | undefined,
): Promise<LoginCheck> {
  const { readyTimeoutMs } = providerConfig(provider.id);
  let context: BrowserContext;
  try {
    context = await chromium.launchPersistentContext(providerProfileDir(provider.id, profile), {
      headless: true,
      ...(executable ? { executablePath: executable } : {}),
      viewport: { width: 1280, height: 900 },
    });
  } catch (error) {
    // Most often the previous window has not released the profile yet.
    return { ok: false, retry: true, detail: `could not open the saved profile (${firstLine(error)})` };
  }

  const waitMs = Math.min(Math.max(readyTimeoutMs, 10_000), 30_000);
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(provider.url, { waitUntil: 'domcontentloaded', timeout: 20_000 });
    return await waitForLogin(page, provider, waitMs);
  } catch (error) {
    return { ok: false, retry: false, detail: `could not check ${provider.url} (${firstLine(error)})` };
  } finally {
    await context.close().catch(() => undefined);
  }
}

function loginFailure(provider: ProviderConfig, profile: string, detail: string): Error {
  const suffix = profile === 'default' ? '' : ` ${profile}`;
  const host = new URL(provider.url).hostname;
  const moved =
    provider.id === 'copilot'
      ? ' Microsoft moved Copilot to copilot.com, so a session saved on copilot.microsoft.com is not reused.'
      : '';
  return new Error(
    `${provider.label}: the saved profile is not signed in (${detail}).${moved}\n` +
      `Requests would fail with needs_login. Run \`bun run login ${provider.id}${suffix}\` again, sign in at ${host} until the chat opens, then press Enter in the terminal (or close the window).`,
  );
}

/**
 * Login uses a Playwright-driven Chrome window with `--enable-automation`
 * removed, not a plain `chrome --user-data-dir` process. Chrome encrypts its
 * cookies with the OS keychain, and Playwright cannot decrypt those (verified
 * on macOS: Chrome stored the cookie, Playwright read none), so a plain-Chrome
 * session would always look signed out. One Playwright context also means the
 * session is verified in the same cookie jar the gateway will use.
 *
 * The optional second argument selects an account profile (`bun run login
 * copilot work`), which requests then address with `x-profile: work`.
 */
export async function login(providerName = 'copilot', profileName = 'default'): Promise<void> {
  const provider = resolveProvider(providerName);
  const profile = sanitizeProfile(profileName);
  await releaseBrowser(provider.id, profile);
  const dir = providerProfileDir(provider.id, profile);
  const executable = findBrowser();
  console.log(`Opening ${provider.label} at ${provider.url}`);
  console.log(`Profile: ${dir}${profile === 'default' ? '' : ` (send x-profile: ${profile})`}`);

  let context: BrowserContext;
  try {
    context = await chromium.launchPersistentContext(dir, {
      headless: false,
      ...(executable ? { executablePath: executable } : {}),
      ignoreDefaultArgs: ['--enable-automation'],
      args: ['--disable-blink-features=AutomationControlled', '--no-first-run', '--no-default-browser-check'],
      viewport: { width: 1280, height: 900 },
    });
  } catch (error) {
    const detail = firstLine(error);
    throw new Error(`Could not open a browser for ${provider.label}: ${detail}. ${launchHint(detail)}`);
  }

  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto(provider.url, { waitUntil: 'domcontentloaded', timeout: 20_000 }).catch(() => undefined);
  console.log(
    'Sign in with your own account and complete any challenge yourself. Then press ENTER in this terminal while the window stays open, or close the window once the chat is visible.',
  );

  const outcome = await waitForEnterOrClose(context);
  const waitMs = Math.min(Math.max(providerConfig(provider.id).readyTimeoutMs, 10_000), 30_000);
  let result: LoginCheck;
  if (outcome === 'closed') {
    console.log('Browser closed; checking the saved profile in the background...');
    result = await verifySavedSession(provider, profile, executable);
    for (let attempt = 1; !result.ok && result.retry && attempt < 3; attempt++) {
      await sleep(1_000);
      result = await verifySavedSession(provider, profile, executable);
    }
  } else {
    console.log('Checking the saved session...');
    try {
      result = await waitForLogin(page, provider, waitMs);
    } catch (error) {
      result = { ok: false, retry: false, detail: `could not read the login page (${firstLine(error)})` };
    }
    await context.close().catch(() => undefined);
  }

  if (!result.ok) throw loginFailure(provider, profile, result.detail);
  console.log(`Session verified for ${provider.label} (${profile}). Verify with: bun run check ${provider.id}`);
}
