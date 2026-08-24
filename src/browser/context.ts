import { chromium, type BrowserContext } from 'playwright';
import { config } from '../config.js';
import { providers } from '../providers.js';

let contextPromise: Promise<BrowserContext> | undefined;

export function getContext(): Promise<BrowserContext> {
  contextPromise ??= chromium.launchPersistentContext(config.profileDir, {
    headless: config.headless,
    executablePath: config.executablePath,
    viewport: { width: 1280, height: 900 },
  });
  return contextPromise;
}

export async function login(): Promise<void> {
  const context = await getContext();
  const page = context.pages()[0] ?? await context.newPage();
  for (const provider of Object.values(providers)) {
    console.log(`Opening ${provider.label}. Sign in if needed, then press Enter to continue.`);
    await page.goto(provider.url, { waitUntil: 'domcontentloaded' });
    await new Promise<void>((resolve) => process.stdin.once('data', () => resolve()));
  }
  console.log('All provider sessions have been given a chance to authenticate.');
  await context.close();
  contextPromise = undefined;
}
