import { chromium, type BrowserContext } from 'playwright';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { providers, resolveProvider } from '../providers.js';

let contextPromise: Promise<BrowserContext> | undefined;

function installedBrowserPath(): string | undefined {
  if (config.executablePath && existsSync(config.executablePath)) return config.executablePath;
  if (config.executablePath) throw new Error(`BROWSER_EXECUTABLE_PATH does not exist: ${config.executablePath}`);
  const candidates = process.platform === 'darwin'
    ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', path.join(process.env.HOME ?? '', 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'), '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
    : [];
  return candidates.find((candidate) => existsSync(candidate));
}

export function getContext(): Promise<BrowserContext> {
  contextPromise ??= (async () => {
    const executablePath = installedBrowserPath();
    try {
      return await chromium.launchPersistentContext(config.profileDir, { headless: config.headless, ...(executablePath ? { executablePath } : {}), viewport: { width: 1280, height: 900 } });
    } catch (error) {
      contextPromise = undefined;
      const detail = error instanceof Error ? error.message.split('\n')[0] : String(error);
      throw new Error(`${detail}. Install Chrome/Chromium, or set BROWSER_EXECUTABLE_PATH to its executable.`);
    }
  })();
  return contextPromise;
}

const waitForEnter = () => new Promise<boolean>((resolve) => {
  const onData = () => { process.stdin.off('data', onData); resolve(true); };
  process.stdin.once('data', onData);
  process.stdin.resume();
});

export async function login(providerName = 'copilot'): Promise<void> {
  const provider = resolveProvider(providerName);
  const context = await getContext();
  const page = context.pages()[0] ?? await context.newPage();
  try {
    console.log(`Opening ${provider.label} at ${provider.url}`);
    console.log('A visible browser window should appear. Sign in there, then press Enter here. Do not close the browser window.');
    await page.goto(provider.url, { waitUntil: 'domcontentloaded' });
    const continued = await waitForEnter();
    if (continued && !page.isClosed()) console.log(`${provider.label} login session saved to ${config.profileDir}`);
  } finally {
    if (!context.pages().every((currentPage) => currentPage.isClosed())) await context.close().catch(() => undefined);
    contextPromise = undefined;
  }
}

export const availableProviderNames = Object.keys(providers).join(', ');
