import type { Page } from 'playwright';
import { config, providerConfig } from '../config.js';
import { AdapterError, Cancelled, GatewayError, NeedsHuman, NeedsLogin, RateLimited, ResponseTimeout, abortError } from '../errors.js';
import { flattenMessages, type ChatMessage } from '../prompt.js';
import type { ProviderConfig, ProviderSelectorGroup, ProviderSelectors } from '../providers.js';
import { captureArtifacts } from './debug.js';
import { getPage, releaseBrowser } from './browser.js';
import { extractMarkdownLast } from './markdown.js';

export type CompletionOptions = { signal?: AbortSignal; onDelta?: (delta: string) => void };

const CHALLENGE_TITLE_RE = /just a moment|attention required|verify you are human|are you a robot|access denied|captcha|request could not be satisfied|403 forbidden|blocked/i;
const LIMIT_RE = /too many requests|rate limit|usage limit|reached (your|the|our)[\w ]{0,30}limit|limit (reached|exceeded)|try again (later|in)/i;

type SelectorProbe = { selector: string; count?: number; visible?: number; error?: string };
type ProbeReport = Record<string, SelectorProbe[]>;

/**
 * Same `new Function` trick the markdown extractor uses: Bun rewrites named
 * functions with a `__name(...)` helper that does not exist in the page.
 */
const probeFn = new Function('groups', `var out = {};
Object.keys(groups).forEach(function (key) {
  out[key] = groups[key].map(function (selector) {
    var elements;
    try { elements = Array.prototype.slice.call(document.querySelectorAll(selector)); }
    catch (error) { return { selector: selector, error: String(error) }; }
    var visible = elements.filter(function (element) {
      var rect = element.getBoundingClientRect();
      var style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    });
    return { selector: selector, count: elements.length, visible: visible.length };
  });
});
return out;`) as (groups: Record<string, string[]>) => ProbeReport;

const bodyTailFn = new Function('return document.body ? document.body.innerText.slice(-4000) : "";') as () => string;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const selectorsFor = (provider: ProviderConfig): ProviderSelectors => providerConfig(provider.id).selectors;
const joinSelectors = (selectors: string[]) => selectors.join(', ');

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
};

const urlDetail = (url: string): string => {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname}${parsed.pathname}`;
  } catch {
    return url;
  }
};

const needsLogin = (provider: ProviderConfig, why: string) =>
  new NeedsLogin(`${provider.label}: not logged in (${why}). Run \`bun run login ${provider.id}\`, sign in with your own account, then close the window.`, provider.id);

/** URL patterns we know are login redirects. */
function loginRedirect(provider: ProviderConfig, url: string): string | null {
  for (const pattern of provider.loginUrlPatterns) {
    if (new RegExp(pattern, 'i').test(url)) return `redirected to ${urlDetail(url)}`;
  }
  return null;
}

/** A page on an unrelated host is a login redirect (account.google.com, login.microsoftonline.com, ...). */
function foreignHost(provider: ProviderConfig, url: string): string | null {
  const host = hostOf(url);
  if (!host || !provider.hostSuffixes.length) return null;
  const known = provider.hostSuffixes.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
  return known ? null : `redirected to ${urlDetail(url)}`;
}

async function probe(page: Page, provider: ProviderConfig, ...groups: ProviderSelectorGroup[]): Promise<ProbeReport> {
  const selectors = selectorsFor(provider);
  const payload: Record<string, string[]> = {};
  for (const group of groups) payload[group] = selectors[group];
  return page.evaluate(probeFn, payload);
}

const anyVisible = (report: ProbeReport, group: string) => (report[group] ?? []).some((entry) => (entry.visible ?? 0) > 0);

async function checkHuman(page: Page, provider: ProviderConfig): Promise<void> {
  const title = await page.title().catch(() => '');
  if (CHALLENGE_TITLE_RE.test(title)) {
    throw new NeedsHuman(
      `${provider.label} is showing a bot-check/challenge page (title: ${JSON.stringify(title)}). Solve it yourself with \`bun run login ${provider.id}\`.`,
      provider.id,
    );
  }
  const report = await probe(page, provider, 'humanChallenge').catch(() => undefined);
  if (report && anyVisible(report, 'humanChallenge')) {
    throw new NeedsHuman(
      `${provider.label} is showing a captcha/challenge. Solve it yourself with \`bun run login ${provider.id}\`.`,
      provider.id,
    );
  }
}

async function openChat(page: Page, provider: ProviderConfig): Promise<void> {
  const url = provider.newChatUrl ?? provider.url;
  const timeout = Math.max(providerConfig(provider.id).readyTimeoutMs, 15_000);
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout });
  } catch (error) {
    const detail = error instanceof Error ? error.message.split('\n')[0] : String(error);
    throw new AdapterError(`${provider.label}: could not load ${url} (${detail})`, provider.id);
  }
}

/** Wait until the page is logged in and shows a composer, or fail with a typed error. */
async function ensureReady(page: Page, provider: ProviderConfig): Promise<void> {
  const settings = providerConfig(provider.id);
  const startedAt = Date.now();
  const deadline = startedAt + settings.readyTimeoutMs;
  let inputSeenAt: number | undefined;
  while (true) {
    await checkHuman(page, provider);
    const redirected = loginRedirect(provider, page.url());
    if (redirected) throw needsLogin(provider, redirected);

    const report = await probe(page, provider, 'loggedOut', 'loggedIn', 'input');
    if (anyVisible(report, 'input')) {
      // A usable composer wins over a stray header sign-in link.
      inputSeenAt ??= Date.now();
      const confirmed = !selectorsFor(provider).loggedIn.length || anyVisible(report, 'loggedIn');
      if (confirmed || Date.now() - inputSeenAt > 4_000) return;
    } else if (anyVisible(report, 'loggedOut')) {
      throw needsLogin(provider, 'login wall visible');
    } else {
      const foreign = foreignHost(provider, page.url());
      if (foreign && Date.now() - startedAt > 3_000) throw needsLogin(provider, foreign);
    }

    if (Date.now() > deadline) {
      throw new AdapterError(
        `${provider.label}: page did not reach a usable state within ${settings.readyTimeoutMs}ms (url=${page.url()}); its selectors may need updating`,
        provider.id,
      );
    }
    await sleep(400);
  }
}

const assistantSelector = (provider: ProviderConfig) => joinSelectors(selectorsFor(provider).assistant);

async function countReplies(page: Page, provider: ProviderConfig): Promise<number> {
  const selector = assistantSelector(provider);
  return selector ? page.locator(selector).count() : 0;
}

async function replyText(page: Page, provider: ProviderConfig): Promise<string> {
  const selector = assistantSelector(provider);
  if (!selector) return '';
  return extractMarkdownLast(page.locator(selector)).catch(() => '');
}

async function sendPrompt(page: Page, provider: ProviderConfig, prompt: string): Promise<void> {
  const settings = providerConfig(provider.id);
  const input = page.locator(joinSelectors(selectorsFor(provider).input)).first();
  await input.waitFor({ state: 'visible', timeout: settings.readyTimeoutMs });
  try {
    await input.fill(prompt, { timeout: config.requestTimeoutMs });
  } catch {
    throw new AdapterError(`${provider.label}: the composer rejected the prompt; its UI may have changed`, provider.id);
  }
  await sleep(300);

  const sendSelector = joinSelectors(selectorsFor(provider).send);
  if (sendSelector) {
    const button = page.locator(sendSelector).first();
    try {
      if (await button.isVisible() && await button.isEnabled()) {
        await button.click();
        return;
      }
    } catch {
      /* no usable send button; Enter is the fallback */
    }
  }
  await input.press('Enter');
}

async function isGenerating(page: Page, provider: ProviderConfig): Promise<boolean> {
  if (!selectorsFor(provider).stop.length) return false;
  const report = await probe(page, provider, 'stop').catch(() => undefined);
  return report ? anyVisible(report, 'stop') : false;
}

async function stopGeneration(page: Page, provider: ProviderConfig): Promise<void> {
  const selector = joinSelectors(selectorsFor(provider).stop);
  if (!selector) return;
  await page.locator(selector).first().click({ timeout: 2_000 }).catch(() => undefined);
}

async function limitMessage(page: Page, provider: ProviderConfig): Promise<string | null> {
  const bannerSelector = joinSelectors(selectorsFor(provider).errorBanner);
  if (bannerSelector) {
    const banner = page.locator(bannerSelector).first();
    if (await banner.isVisible().catch(() => false)) {
      const text = await banner.innerText({ timeout: 2_000 }).catch(() => '');
      return text.slice(0, 200) || 'error banner visible';
    }
  }
  const body = await page.evaluate(bodyTailFn).catch(() => '');
  const match = LIMIT_RE.exec(body ?? '');
  return match ? match[0] : null;
}

/**
 * Watches the last assistant message grow and yields deltas as they appear.
 * Completion is the stop button disappearing (or no stop selector) plus text
 * unchanged for `settleMs`, which is what webai-gateway used.
 */
async function streamReply(page: Page, provider: ProviderConfig, repliesBefore: number, options: CompletionOptions): Promise<string> {
  const settings = providerConfig(provider.id);
  const startedAt = Date.now();
  let lastChangeAt = startedAt;
  let lastCheckAt = 0;
  let lastText = '';
  let emitted = '';

  while (true) {
    if (options.signal?.aborted) {
      await stopGeneration(page, provider);
      throw abortError();
    }

    const now = Date.now();
    if (now - lastCheckAt > 2_000) {
      lastCheckAt = now;
      await checkHuman(page, provider);
      const redirected = loginRedirect(provider, page.url());
      if (redirected) throw needsLogin(provider, redirected);
    }

    const text = (await countReplies(page, provider)) > repliesBefore ? await replyText(page, provider) : '';
    if (text && text !== lastText) {
      lastText = text;
      lastChangeAt = Date.now();
      if (text.startsWith(emitted) && text.length > emitted.length) {
        options.onDelta?.(text.slice(emitted.length));
        emitted = text;
      }
    }

    const generating = await isGenerating(page, provider);
    if (lastText && !generating && Date.now() - lastChangeAt >= settings.settleMs) break;

    if (!lastText && Date.now() - startedAt > settings.firstTokenTimeoutMs) {
      const limit = await limitMessage(page, provider);
      if (limit) {
        throw new RateLimited(`${provider.label} appears to show a limit message (${JSON.stringify(limit)}). Not retrying; wait and try later.`, provider.id);
      }
      throw new ResponseTimeout(`${provider.label}: no reply started within ${settings.firstTokenTimeoutMs}ms`, provider.id);
    }
    if (Date.now() - startedAt > settings.maxResponseMs) {
      await stopGeneration(page, provider);
      throw new ResponseTimeout(`${provider.label}: response exceeded ${settings.maxResponseMs}ms`, provider.id);
    }
    await sleep(settings.pollMs);
  }

  // Text can be rewritten at the very end (markdown re-render); emit the tail.
  if (lastText.startsWith(emitted) && lastText.length > emitted.length) {
    options.onDelta?.(lastText.slice(emitted.length));
  }
  return lastText;
}

export async function completeWithProvider(provider: ProviderConfig, messages: ChatMessage[], options: CompletionOptions = {}): Promise<string> {
  try {
    if (options.signal?.aborted) throw abortError();
    const page = await getPage(provider.id);
    await openChat(page, provider);
    await ensureReady(page, provider);
    const repliesBefore = await countReplies(page, provider);
    await sendPrompt(page, provider, flattenMessages(messages));
    return await streamReply(page, provider, repliesBefore, options);
  } catch (error) {
    if (error instanceof Cancelled) throw error;
    if (error instanceof GatewayError) {
      const artifacts = await captureArtifacts(provider.id, error.code);
      if (artifacts) error.message = `${error.message} [debug artifacts: ${artifacts}]`;
      throw error;
    }
    const artifacts = await captureArtifacts(provider.id, 'unexpected');
    await releaseBrowser(provider.id);
    const detail = error instanceof Error ? `${error.name}: ${error.message.slice(0, 200)}` : String(error);
    throw new AdapterError(
      `${provider.label}: unexpected failure (${detail})${artifacts ? ` [debug artifacts: ${artifacts}]` : ''}`,
      provider.id,
    );
  }
}

export type ProviderCheck = { site: string; status: string; message?: string; debug?: string | null };

/** Status probe used by `bun run check`, `doctor` and the debug endpoints. */
export async function checkProvider(provider: ProviderConfig): Promise<ProviderCheck> {
  try {
    const page = await getPage(provider.id);
    await openChat(page, provider);
    await ensureReady(page, provider);
    return { site: provider.id, status: 'ok' };
  } catch (error) {
    const code = error instanceof GatewayError ? error.code : 'error';
    const debug = await captureArtifacts(provider.id, code);
    return {
      site: provider.id,
      status: code,
      message: error instanceof Error ? error.message : String(error),
      debug,
    };
  }
}

export async function selectorReport(provider: ProviderConfig): Promise<Record<string, unknown>> {
  const page = await getPage(provider.id);
  const groups = Object.keys(selectorsFor(provider)) as ProviderSelectorGroup[];
  const report = await probe(page, provider, ...groups);
  return { ...report, _page: { url: page.url(), title: await page.title().catch(() => '') } };
}

export async function captureProvider(provider: ProviderConfig, reason: string): Promise<string | null> {
  const report = await selectorReport(provider).catch(() => undefined);
  return captureArtifacts(provider.id, reason, report);
}
