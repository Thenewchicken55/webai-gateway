import type { Locator, Page } from 'playwright';
import { getContext } from './context.js';
import type { ProviderConfig } from '../providers.js';
import { config } from '../config.js';

export type CompletionOptions = { signal?: AbortSignal };

type Message = { role: string; content: string };

/**
 * Web chat UIs are not built to receive an entire agentic payload (system
 * prompt, tool schemas, tool results) in one paste; large pastes reliably
 * fail or hang against a real, React-controlled composer. Keeping only the
 * most recent content bounds what actually gets typed, regardless of how
 * much the API-level request was allowed to contain.
 *
 * System messages are truncated separately from the tail of the
 * conversation: clients like aider put their critical formatting
 * instructions in the system message (the earliest one), so trimming
 * everything uniformly from the front reliably destroys exactly the
 * instructions needed to parse the reply, while keeping raw file content
 * that's useless without them.
 */
export const flattenMessages = (messages: Message[], maxChars = config.composerMaxChars): string => {
  const systemText = messages.filter((message) => message.role === 'system').map((message) => message.content).join('\n\n');
  const restFlat = messages.filter((message) => message.role !== 'system')
    .map((message) => `${message.role.toUpperCase()}:\n${message.content}`).join('\n\n');
  const full = systemText ? `SYSTEM:\n${systemText}\n\n${restFlat}` : restFlat;
  if (full.length <= maxChars) return full;

  const systemBudget = Math.min(systemText.length, Math.floor(maxChars * 0.6));
  const truncatedSystem = systemText.length > systemBudget
    ? `${systemText.slice(0, systemBudget)}\n[...system prompt truncated...]`
    : systemText;
  const remainingBudget = Math.max(0, maxChars - truncatedSystem.length - 40);
  const truncatedRest = restFlat.length > remainingBudget
    ? `[earlier context truncated]\n\n${restFlat.slice(-remainingBudget)}`
    : restFlat;
  return truncatedSystem ? `SYSTEM:\n${truncatedSystem}\n\n${truncatedRest}` : truncatedRest;
};

/**
 * Chat UIs render markdown to HTML; reading .innerText/.textContent loses
 * the code-fence and emphasis markers that clients like aider need to parse
 * a reply as an edit. This walks the live DOM in the page (not a string
 * parse) and reconstructs markdown from semantic tags, so a fenced code
 * block, bold text, or a list survives the round trip.
 *
 * Built via `new Function(...)` from a plain-JS source string rather than a
 * TS closure: Bun/tsx's transpiler rewrites nested named functions to call a
 * `__name(fn, "name")` helper for name preservation, and Playwright
 * serializes page functions via .toString() to ship them into the browser -
 * that helper call comes along in the text but the helper itself doesn't
 * exist in the page, producing "ReferenceError: __name is not defined".
 * `new Function` parses the body at runtime, never through Bun's static
 * transform, so its .toString() is clean; it's still a real Function object,
 * so Playwright calls it with the elements array the normal way (unlike
 * passing the string itself to evaluateAll, which evaluates it as a bare
 * expression instead of invoking it with the matched elements).
 */
const extractMarkdownFn = new Function('elements', `return elements.map((root) => {
  function findLanguage(pre) {
    for (let ancestor = pre.parentElement, hops = 0; ancestor && hops < 5; ancestor = ancestor.parentElement, hops++) {
      const label = Array.from(ancestor.querySelectorAll('.capitalize')).find((el) => !pre.contains(el));
      if (label && label.textContent && label.textContent.trim()) return label.textContent.trim().toLowerCase();
    }
    return '';
  }
  function children(element) {
    return Array.from(element.childNodes).map(convert).join('');
  }
  function convert(node) {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent || '';
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    const element = node;
    switch (element.tagName.toLowerCase()) {
      case 'pre': {
        const code = element.querySelector('code') || element;
        return '\\n\`\`\`' + findLanguage(element) + '\\n' + (code.textContent || '').replace(/\\n+$/, '') + '\\n\`\`\`\\n';
      }
      case 'code':
        return element.closest('pre') ? children(element) : '\`' + children(element) + '\`';
      case 'strong': case 'b':
        return '**' + children(element) + '**';
      case 'em': case 'i':
        return '*' + children(element) + '*';
      case 'li':
        return '- ' + children(element) + '\\n';
      case 'br':
        return '\\n';
      case 'button': case 'svg':
        return '';
      case 'span':
        return element.classList && element.classList.contains('capitalize') ? '' : children(element);
      case 'p': case 'div': case 'ul': case 'ol':
        return children(element) + '\\n\\n';
      case 'a': {
        const href = element.getAttribute('href');
        return href ? '[' + children(element) + '](' + href + ')' : children(element);
      }
      default:
        return children(element);
    }
  }
  return convert(root).replace(/\\n{3,}/g, '\\n\\n').trim();
});`) as (elements: Element[]) => string[];

async function extractMarkdownAll(locator: Locator): Promise<string[]> {
  return locator.evaluateAll(extractMarkdownFn);
}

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
  const before = await extractMarkdownAll(responseLocator);
  const composer = page.locator(provider.composer).first();
  await composer.waitFor({ state: 'visible', timeout: config.requestTimeoutMs });
  try {
    await composer.fill(flattenMessages(messages), { timeout: config.requestTimeoutMs });
  } catch {
    throw new Error(`${provider.label} did not accept the prompt; its composer may have rejected the input or its UI may have changed`);
  }
  throwIfAborted(options.signal);
  await page.locator(provider.send).first().click();

  const answer = await waitForStableResponse(
    () => extractMarkdownAll(responseLocator).then((candidates) => candidates.at(-1) ?? ''),
    { baseline: before.at(-1) ?? '', signal: options.signal },
  );
  if (answer === null) {
    throw new Error(`${provider.label} timed out waiting for a response; its UI may have changed`);
  }
  return answer;
}
