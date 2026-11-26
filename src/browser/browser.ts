import { chromium, type BrowserContext, type Page } from 'playwright';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { config, providerConfig } from '../config.js';
import { resolveProvider, type ProviderId } from '../providers.js';

/**
 * One persistent profile per provider (profiles were previously shared). This
 * keeps accounts isolated, allows per-site headless overrides, and lets two
 * providers run at the same time.
 */
const contexts = new Map<ProviderId, Promise<BrowserContext>>();
const requestCounts = new Map<ProviderId, number>();
/** Guards the close listener: a deliberate release must not clear a newer context. */
const epochs = new Map<ProviderId, number>();
/** Pages owned by conversations; the shared page must never navigate them away. */
const reservedPages = new Set<Page>();

export function findBrowser(): string | undefined {
  if (config.executablePath) {
    if (!existsSync(config.executablePath)) throw new Error(`BROWSER_EXECUTABLE_PATH does not exist: ${config.executablePath}`);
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

export function providerProfileDir(id: ProviderId): string {
  const dir = path.join(config.profileDir, id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(config.profileDir, 0o700);
    chmodSync(dir, 0o700);
  } catch {
    /* best effort: Windows and some filesystems ignore modes */
  }
  return dir;
}

async function launch(id: ProviderId, epoch: number): Promise<BrowserContext> {
  const executablePath = findBrowser();
  try {
    const context = await chromium.launchPersistentContext(providerProfileDir(id), {
      headless: providerConfig(id).headless,
      ...(executablePath ? { executablePath } : {}),
      viewport: { width: 1280, height: 900 },
    });
    // A crash closes the context without our asking; forget it so the next
    // request relaunches instead of reusing a dead browser.
    context.on('close', () => {
      if (epochs.get(id) !== epoch) return;
      contexts.delete(id);
      requestCounts.delete(id);
    });
    return context;
  } catch (error) {
    const detail = error instanceof Error ? error.message.split('\n')[0] : String(error);
    throw new Error(`${detail}. Install Chrome/Chromium, or set BROWSER_EXECUTABLE_PATH to its executable.`);
  }
}

export function getContext(id: ProviderId): Promise<BrowserContext> {
  let promise = contexts.get(id);
  if (!promise) {
    const epoch = (epochs.get(id) ?? 0) + 1;
    epochs.set(id, epoch);
    requestCounts.set(id, 0);
    promise = launch(id, epoch);
    contexts.set(id, promise);
    promise.catch(() => {
      if (epochs.get(id) === epoch) {
        contexts.delete(id);
        requestCounts.delete(id);
      }
    });
  }
  return promise;
}

/** Counts a request served by this profile (used for periodic recycling). */
export function noteRequest(id: ProviderId): number {
  const count = (requestCounts.get(id) ?? 0) + 1;
  requestCounts.set(id, count);
  return count;
}

export function shouldRecycle(id: ProviderId, limit = providerConfig(id).maxRequestsPerBrowser): boolean {
  return limit > 0 && (requestCounts.get(id) ?? 0) >= limit;
}

export async function getPage(id: ProviderId): Promise<Page> {
  const context = await getContext(id);
  const pages = context.pages().filter((page) => !page.isClosed() && !reservedPages.has(page));
  const page = pages[0] ?? await context.newPage();
  for (const extra of pages.slice(1)) await extra.close().catch(() => undefined);
  return page;
}

/** A fresh, unpinned tab (conversation affinity keeps it open across turns). */
export async function newPage(id: ProviderId): Promise<Page> {
  const context = await getContext(id);
  return context.newPage();
}

export function reservePage(page: Page): void {
  reservedPages.add(page);
}

export function unreservePage(page: Page): void {
  reservedPages.delete(page);
}

/** The page only if a browser is already running (used for failure artifacts). */
export async function peekPage(id: ProviderId): Promise<Page | undefined> {
  const promise = contexts.get(id);
  if (!promise) return undefined;
  try {
    const context = await promise;
    return context.pages().find((page) => !page.isClosed());
  } catch {
    return undefined;
  }
}

export function isBrowserOpen(id: ProviderId): boolean {
  return contexts.has(id);
}

/** Close one provider's browser so its profile is no longer locked (e.g. before `login`). */
export async function releaseBrowser(id: ProviderId): Promise<void> {
  const promise = contexts.get(id);
  if (!promise) return;
  contexts.delete(id);
  requestCounts.delete(id);
  // Bump the epoch so the context's own close listener ignores this release.
  epochs.set(id, (epochs.get(id) ?? 0) + 1);
  try {
    const context = await promise;
    await context.close();
  } catch {
    /* already gone */
  }
}

export async function closeAll(): Promise<void> {
  await Promise.all([...contexts.keys()].map((id) => releaseBrowser(id)));
}

const waitForEnter = () => new Promise<void>((resolve) => {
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
 */
export async function login(providerName = 'copilot'): Promise<void> {
  const provider = resolveProvider(providerName);
  await releaseBrowser(provider.id);
  const dir = providerProfileDir(provider.id);
  const executable = findBrowser();
  console.log(`Opening ${provider.label} at ${provider.url}`);
  console.log(`Profile: ${dir}`);

  if (executable) {
    console.log('Sign in there with your own account, complete any challenge, then CLOSE the window.');
    const openedAt = Date.now();
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      const child = spawn(executable, [
        `--user-data-dir=${dir}`,
        '--password-store=basic',
        '--no-first-run',
        '--no-default-browser-check',
        '--new-window',
        provider.url,
      ], { stdio: 'ignore' });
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
    const context = await chromium.launchPersistentContext(dir, { headless: false, viewport: { width: 1280, height: 900 } });
    const page = context.pages()[0] ?? await context.newPage();
    await page.goto(provider.url, { waitUntil: 'domcontentloaded' }).catch(() => undefined);
    console.log('Sign in there, then press Enter in this terminal.');
    await waitForEnter();
    await context.close().catch(() => undefined);
  }

  console.log(`Session saved for ${provider.label}. Verify with: bun run check ${provider.id}`);
}
