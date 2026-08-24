import type { Page } from 'playwright';
import { getContext } from './context.js';
import type { ProviderConfig } from '../providers.js';
import { config } from '../config.js';

export type CompletionOptions = { signal?: AbortSignal };

type Message = { role: string; content: string };

export const flattenMessages = (messages: Message[]) =>
  messages.map((message) => `${message.role.toUpperCase()}:\n${message.content}`).join('\n\n');

const abortError = () => new DOMException('The request was cancelled', 'AbortError');

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw abortError();
}

export async function completeWithProvider(provider: ProviderConfig, messages: Message[], options: CompletionOptions = {}): Promise<string> {
  throwIfAborted(options.signal);
  const context = await getContext();
  const page = context.pages()[0] ?? await context.newPage();
  await page.goto(provider.url, { waitUntil: 'domcontentloaded', timeout: config.requestTimeoutMs });
  throwIfAborted(options.signal);

  const title = (await page.title()).toLowerCase();
  const bodyText = (await page.locator('body').innerText().catch(() => '')).toLowerCase();
  if (/sign in|log in|verify you are human|captcha|cloudflare/.test(`${title} ${bodyText}`) && !(await page.locator(provider.composer).count())) {
    throw new Error(`${provider.label} requires an interactive login or challenge; run the login command first`);
  }

  const responseLocator = page.locator(provider.response);
  const before = await responseLocator.allTextContents();
  const composer = page.locator(provider.composer).first();
  await composer.waitFor({ state: 'visible', timeout: config.requestTimeoutMs });
  await composer.fill(flattenMessages(messages));
  throwIfAborted(options.signal);
  await page.locator(provider.send).first().click();

  const deadline = Date.now() + config.requestTimeoutMs;
  while (Date.now() < deadline) {
    throwIfAborted(options.signal);
    const candidates = await responseLocator.allTextContents();
    const latest = candidates.at(-1)?.trim() ?? '';
    if (latest && latest !== (before.at(-1)?.trim() ?? '')) return latest;
    await page.waitForTimeout(250);
  }
  throw new Error(`${provider.label} timed out waiting for a response; its UI may have changed`);
}
