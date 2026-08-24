import { chromium, type BrowserContext } from 'playwright';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { providers } from '../providers.js';

let contextPromise: Promise<BrowserContext> | undefined;

function installedBrowserPath(): string | undefined {
  if (config.executablePath && existsSync(config.executablePath)) return config.executablePath;
  if (config.executablePath) throw new Error(`BROWSER_EXECUTABLE_PATH does not exist: ${config.executablePath}`);
  const candidates = process.platform === 'darwin'
    ? [
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        path.join(process.env.HOME ?? '', 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
        '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
        '/Applications/Chromium.app/Contents/MacOS/Chromium',
        '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      ]
    : [];
  return candidates.find((candidate) => existsSync(candidate));
}

export function getContext(): Promise<BrowserContext> {
  contextPromise ??= (async () => {
    const executablePath = installedBrowserPath();
    try {
      return await chromium.launchPersistentContext(config.profileDir, {
        headless: config.headless,
        ...(executablePath ? { executablePath } : {}),
        viewport: { width: 1280, height: 900 },
      });
    } catch (error) {
      contextPromise = undefined;
      const detail = error instanceof Error ? error.message.split('\n')[0] : String(error);
      throw new Error(`${detail}. Install a browser with "bun run install-browser", or set BROWSER_EXECUTABLE_PATH to an installed Chrome/Chromium binary.`);
    }
  })();
  return contextPromise;
}

export async function login(): Promise<void> {
  const context = await getContext();
  const page = context.pages()[0] ?? await context.newPage();
  try {
    for (const provider of Object.values(providers)) {
      console.log(`Opening ${provider.label}. Sign in if needed, then press Enter to continue.`);
      await page.goto(provider.url, { waitUntil: 'domcontentloaded' });
      await new Promise<void>((resolve) => process.stdin.once('data', () => resolve()));
    }
    console.log('All provider sessions have been given a chance to authenticate.');
  } finally {
    await context.close();
    contextPromise = undefined;
  }
}
