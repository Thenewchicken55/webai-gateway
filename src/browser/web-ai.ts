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

/**
 * Polls until the captured text has stopped changing long enough to be a
 * finished answer. Returning at the first change would truncate streaming
 * responses to their first tokens.
 */
export async function waitForStableResponse(
  readLatest: () => Promise<string>,
  options: { baseline: string; signal?: AbortSignal; timeoutMs?: number; stabilityMs?: number; pollIntervalMs?: number },
): Promise<string | null> {
  const timeoutMs = options.timeoutMs ?? config.requestTimeoutMs;
  const stabilityMs = options.stabilityMs ?? 1_500;
  const pollIntervalMs = options.pollIntervalMs ?? 250;
  const baseline = options.baseline.trim();
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  const deadline = Date.now() + timeoutMs;
  let current = baseline;
  let lastChangeAt = Date.now();
  while (Date.now() < deadline) {
    throwIfAborted(options.signal);
    const latest = (await readLatest()).trim();
    if (latest && latest !== current) {
      current = latest;
      lastChangeAt = Date.now();
    }
    if (current !== baseline && Date.now() - lastChangeAt >= stabilityMs) return current;
    await sleep(pollIntervalMs);
  }
  return null;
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

  const answer = await waitForStableResponse(
    () => responseLocator.allTextContents().then((candidates) => candidates.at(-1) ?? ''),
    { baseline: before.at(-1) ?? '', signal: options.signal },
  );
  if (answer === null) {
    throw new Error(`${provider.label} timed out waiting for a response; its UI may have changed`);
  }
  return answer;
}
