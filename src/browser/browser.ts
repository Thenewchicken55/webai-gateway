import { chromium, type BrowserContext, type Page } from 'playwright';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { config, providerConfig } from '../config.js';
import { logEvent } from '../log.js';
import { resolveProvider, type ProviderId } from '../providers.js';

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

const waitForEnter = () =>
  new Promise<void>((resolve) => {
    if (!process.stdin.isTTY) return resolve();
    const onData = () => {
      process.stdin.off('data', onData);
      resolve();
    };
    process.stdin.once('data', onData);
    process.stdin.resume();
  });

/**
 * Login opens the profile in a *plain* Chrome window without Playwright's
 * automation flags, which is what makes Microsoft/Google/Cloudflare sign-in
 * flows behave normally. The profile is then reused by Playwright.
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

  if (executable) {
    console.log('Sign in there with your own account, complete any challenge, then CLOSE the window.');
    const openedAt = Date.now();
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      const child = spawn(
        executable,
        [
          `--user-data-dir=${dir}`,
          '--password-store=basic',
          '--no-first-run',
          '--no-default-browser-check',
          '--new-window',
          provider.url,
        ],
        { stdio: 'ignore' },
      );
      child.once('error', reject);
      child.once('exit', (code) => resolve(code));
    });
    if (Date.now() - openedAt < 1_500) {
      // Chrome handed off to an already-running instance; wait for the user instead.
      console.log('Press Enter in this terminal once you have finished signing in.');
      await waitForEnter();
    }
    console.log(`Browser closed (exit ${exitCode ?? 'unknown'}).`);
  } else {
    console.log('No system Chrome/Chromium found; falling back to a Playwright browser window.');
    const context = await chromium.launchPersistentContext(dir, {
      headless: false,
      viewport: { width: 1280, height: 900 },
    });
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(provider.url, { waitUntil: 'domcontentloaded' }).catch(() => undefined);
    console.log('Sign in there, then press Enter in this terminal.');
    await waitForEnter();
    await context.close().catch(() => undefined);
  }

  console.log(`Session saved for ${provider.label} (${profile}). Verify with: bun run check ${provider.id}`);
}
