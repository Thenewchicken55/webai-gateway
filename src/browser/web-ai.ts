import type { Page } from 'playwright';
import { config, providerConfig, providerSelectors, type ProviderSettings } from '../config.js';
import {
  AdapterError,
  Cancelled,
  GatewayError,
  NeedsHuman,
  NeedsLogin,
  RateLimited,
  ResponseTimeout,
  StreamRewritten,
  UnsupportedFeature,
  abortError,
} from '../errors.js';
import { logEvent } from '../log.js';
import { flattenMessages, type ChatMessage } from '../prompt.js';
import { attachmentsForTurn, type Attachment } from '../attachments.js';
import type { ProviderConfig, ProviderSelectorGroup, ProviderSelectors } from '../providers.js';
import { captureArtifacts } from './debug.js';
import { getPage, noteRequest, releaseBrowser, sanitizeProfile, shouldRecycle } from './browser.js';
import { conversationPage, resetConversation } from '../conversations.js';
import { extractMarkdownLast, stableStreamPrefix } from './markdown.js';

export type CompletionOptions = {
  signal?: AbortSignal;
  onDelta?: (delta: string) => void;
  conversationId?: string;
  /** Account profile selected with `x-profile` (default keeps the old layout). */
  profile?: string;
  /** Images/files to upload on the site before the prompt is sent. */
  attachments?: Attachment[];
};

/** Everything the adapter needs for one provider, injectable for tests. */
export type ChatRuntime = { settings: ProviderSettings; selectors: ProviderSelectors };

export const runtimeFor = (provider: ProviderConfig): ChatRuntime => ({
  settings: providerConfig(provider.id),
  selectors: providerSelectors(provider),
});

const CHALLENGE_TITLE_RE =
  /just a moment|attention required|verify you are human|are you a robot|access denied|captcha|request could not be satisfied|403 forbidden|blocked/i;
const LIMIT_RE =
  /too many requests|rate limit|usage limit|reached (your|the|our)[\w ]{0,30}limit|limit (reached|exceeded)|try again (later|in)/i;

/** How long the reply must be unchanged before a vanished stop button is trusted. */
const STOP_GONE_GRACE_MS = 150;

/**
 * How long the model picker's visible labels must stay unchanged before a
 * fuzzy (substring) match is trusted.
 */
const MODEL_SETTLE_MS = 600;

type SelectorProbe = { selector: string; count?: number; visible?: number; error?: string };
type ProbeReport = Record<string, SelectorProbe[]>;

/**
 * Same `new Function` trick as the markdown extractor: Bun rewrites named
 * functions with a `__name(...)` helper that does not exist in the page.
 */
const probeFn = new Function(
  'groups',
  `var out = {};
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
return out;`,
) as (groups: Record<string, string[]>) => ProbeReport;

const bodyTailFn = new Function('return document.body ? document.body.innerText.slice(-4000) : "";') as () => string;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const joinSelectors = (selectors: string[]) => selectors.join(', ');
/** Collapse menu whitespace so a wrapped label still compares equal. */
const labelOf = (text: string) => text.replace(/\s+/g, ' ').trim();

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
  new NeedsLogin(
    `${provider.label}: not logged in (${why}). Run \`bun run login ${provider.id}\`, sign in with your own account, then close the window.`,
    provider.id,
  );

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

async function probe(
  page: Page,
  selectors: ProviderSelectors,
  ...groups: ProviderSelectorGroup[]
): Promise<ProbeReport> {
  const payload: Record<string, string[]> = {};
  for (const group of groups) payload[group] = selectors[group] ?? [];
  return page.evaluate(probeFn, payload);
}

const anyVisible = (report: ProbeReport, group: string) =>
  (report[group] ?? []).some((entry) => (entry.visible ?? 0) > 0);

async function checkHuman(page: Page, provider: ProviderConfig, selectors: ProviderSelectors): Promise<void> {
  const title = await page.title().catch(() => '');
  if (CHALLENGE_TITLE_RE.test(title)) {
    throw new NeedsHuman(
      `${provider.label} is showing a bot-check/challenge page (title: ${JSON.stringify(title)}). Solve it yourself with \`bun run login ${provider.id}\`.`,
      provider.id,
    );
  }
  const report = await probe(page, selectors, 'humanChallenge').catch(() => undefined);
  if (report && anyVisible(report, 'humanChallenge')) {
    throw new NeedsHuman(
      `${provider.label} is showing a captcha/challenge. Solve it yourself with \`bun run login ${provider.id}\`.`,
      provider.id,
    );
  }
}

async function openChat(page: Page, provider: ProviderConfig, settings: ProviderSettings): Promise<void> {
  const url = provider.newChatUrl ?? provider.url;
  const timeout = Math.max(settings.readyTimeoutMs, 15_000);
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout });
  } catch (error) {
    const detail = error instanceof Error ? error.message.split('\n')[0] : String(error);
    throw new AdapterError(`${provider.label}: could not load ${url} (${detail})`, provider.id);
  }
}

/** Wait until the page is logged in and shows a composer, or fail with a typed error. */
async function ensureReady(page: Page, provider: ProviderConfig, runtime: ChatRuntime): Promise<void> {
  const { settings, selectors } = runtime;
  const startedAt = Date.now();
  const deadline = startedAt + settings.readyTimeoutMs;
  let inputSeenAt: number | undefined;
  while (true) {
    await checkHuman(page, provider, selectors);
    const redirected = loginRedirect(provider, page.url());
    if (redirected) throw needsLogin(provider, redirected);

    const report = await probe(page, selectors, 'loggedOut', 'loggedIn', 'input');
    if (anyVisible(report, 'input')) {
      // A usable composer wins over a stray header sign-in link.
      inputSeenAt ??= Date.now();
      const confirmed = !selectors.loggedIn.length || anyVisible(report, 'loggedIn');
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

async function countReplies(page: Page, selectors: ProviderSelectors): Promise<number> {
  const selector = joinSelectors(selectors.assistant);
  return selector ? page.locator(selector).count() : 0;
}

async function replyText(page: Page, selectors: ProviderSelectors): Promise<string> {
  const selector = joinSelectors(selectors.assistant);
  if (!selector) return '';
  return extractMarkdownLast(page.locator(selector)).catch(() => '');
}

/**
 * Upload attachments through the site's file input before the prompt is typed,
 * so the site has them attached when it sends. Hidden inputs work: browsers let
 * automation set files on them, and the UI's own preview follows.
 */
async function attachFiles(
  page: Page,
  provider: ProviderConfig,
  selectors: ProviderSelectors,
  attachments: Attachment[],
  settings: ProviderSettings,
): Promise<void> {
  const selector = joinSelectors(selectors.fileInput);
  const input = selector ? page.locator(selector).first() : undefined;
  if (!input || (await input.count()) === 0) {
    throw new UnsupportedFeature(
      `${provider.label}: this request has ${attachments.length} attachment(s) but the site exposes no file input. Set sites.${provider.id}.selectors.fileInput or send text only.`,
      provider.id,
    );
  }
  try {
    await input.setInputFiles(
      attachments.map((attachment) => ({
        name: attachment.name,
        mimeType: attachment.mime,
        buffer: attachment.data,
      })),
    );
  } catch (error) {
    const detail = error instanceof Error ? error.message.split('\n')[0] : String(error);
    throw new AdapterError(`${provider.label}: the site rejected the upload (${detail})`, provider.id);
  }
  if (!(await waitForUploads(page, selectors, attachments, settings.uploadTimeoutMs))) {
    throw new AdapterError(
      `${provider.label}: the file upload never finished (still uploading or send stayed disabled after ${settings.uploadTimeoutMs}ms). Guest sessions often cannot upload; sign in with \`bun run login ${provider.id}\` or send text only.`,
      provider.id,
    );
  }
}

/** Upload-progress chatter ("Uploading image: 50%") that means the send button is not ready yet. */
const UPLOADING_RE = /uploading|upload in progress|preparing (?:image|file|attachment)/i;

/**
 * Typing and sending while the site is still receiving the file drops the send
 * (Gemini disabled its send button at 50% and the turn then timed out). Wait
 * until the page stops saying it is uploading and the send button is enabled.
 */
async function waitForUploads(
  page: Page,
  selectors: ProviderSelectors,
  attachments: Attachment[],
  timeoutMs: number,
): Promise<boolean> {
  const sendSelector = joinSelectors(selectors.send);
  const deadline = Date.now() + Math.max(1_000, timeoutMs);
  // Nothing shows up in the DOM at the instant `setInputFiles` returns, so give
  // the site a beat to render a chip or progress text before judging its state.
  const registerBy = Math.min(deadline, Date.now() + 5_000);
  let registered = false;
  while (Date.now() < registerBy) {
    const body = await page.evaluate(bodyTailFn).catch(() => '');
    if (UPLOADING_RE.test(body) || attachments.some((attachment) => body.includes(attachment.name))) {
      registered = true;
      break;
    }
    await sleep(250);
  }
  // A site that never mentions the file accepted the input without using it.
  if (!registered) return false;
  let quietSince: number | undefined;
  while (Date.now() < deadline) {
    const busy = UPLOADING_RE.test(await page.evaluate(bodyTailFn).catch(() => ''));
    const ready = sendSelector
      ? await page
          .locator(sendSelector)
          .first()
          .isEnabled()
          .catch(() => true)
      : true;
    if (!busy && ready) {
      quietSince ??= Date.now();
      if (Date.now() - quietSince >= 1_200) return true;
    } else {
      quietSince = undefined;
    }
    await sleep(400);
  }
  return false;
}

async function sendPrompt(
  page: Page,
  provider: ProviderConfig,
  runtime: ChatRuntime,
  prompt: string,
  attachments: Attachment[] = [],
): Promise<void> {
  const { settings, selectors } = runtime;
  if (attachments.length) await attachFiles(page, provider, selectors, attachments, settings);
  const input = page.locator(joinSelectors(selectors.input)).first();
  await input.waitFor({ state: 'visible', timeout: settings.readyTimeoutMs });
  try {
    await input.fill(prompt, { timeout: config.requestTimeoutMs });
  } catch {
    throw new AdapterError(`${provider.label}: the composer rejected the prompt; its UI may have changed`, provider.id);
  }
  await sleep(300);

  const sendSelector = joinSelectors(selectors.send);
  if (sendSelector) {
    const button = page.locator(sendSelector).first();
    try {
      if ((await button.isVisible()) && (await button.isEnabled())) {
        await button.click();
        return;
      }
    } catch {
      /* no usable send button; Enter is the fallback */
    }
  }
  await input.press('Enter');
}

async function isGenerating(page: Page, selectors: ProviderSelectors): Promise<boolean> {
  if (!selectors.stop.length) return false;
  const report = await probe(page, selectors, 'stop').catch(() => undefined);
  return report ? anyVisible(report, 'stop') : false;
}

async function stopGeneration(page: Page, selectors: ProviderSelectors): Promise<void> {
  const selector = joinSelectors(selectors.stop);
  if (!selector) return;
  await page
    .locator(selector)
    .first()
    .click({ timeout: 2_000 })
    .catch(() => undefined);
}

/** Pick a specific model from the site's picker when `sites.<id>.model` is set. */
async function selectModel(page: Page, provider: ProviderConfig, runtime: ChatRuntime): Promise<void> {
  const wanted = runtime.settings.model?.trim();
  if (!wanted) return;
  const { settings, selectors } = runtime;

  const openSelector = joinSelectors(selectors.modelOpen);
  if (openSelector) {
    const trigger = page.locator(openSelector).first();
    if (await trigger.isVisible().catch(() => false)) {
      await trigger.click({ timeout: settings.readyTimeoutMs }).catch(() => undefined);
    }
  }

  const optionsSelector = joinSelectors(selectors.model);
  if (!optionsSelector) {
    throw new AdapterError(
      `${provider.label}: model "${wanted}" is configured but no model selectors exist`,
      provider.id,
    );
  }

  // Playwright's `hasText` is a substring match, so asking for "Sonnet 4.5"
  // could click "Sonnet 4.5 Pro" when it is listed first. Prefer the exact
  // label; only accept a substring when exactly one option contains it.
  //
  // Pickers often render in stages: a near-miss label ("Deep Pro") can show up
  // a beat before the exact one ("Deep"). Acting on a substring match the
  // moment it is seen would then pick the wrong model, so a fuzzy match is only
  // used once the visible labels have stopped changing for the settle window.
  const wantedLabel = labelOf(wanted).toLowerCase();
  const settleMs = Math.min(MODEL_SETTLE_MS, Math.max(100, Math.floor(settings.readyTimeoutMs / 3)));
  const deadline = Date.now() + settings.readyTimeoutMs;
  let signature: string | null = null;
  let stableSince = Date.now();
  while (true) {
    const options = page.locator(optionsSelector);
    const count = await options.count();
    const labels: string[] = [];
    let exact = -1;
    let partial = -1;
    let partialLabel = '';
    let partialCount = 0;
    for (let index = 0; index < count; index += 1) {
      const option = options.nth(index);
      if (!(await option.isVisible().catch(() => false))) continue;
      const label = labelOf((await option.textContent({ timeout: 1_000 }).catch(() => '')) ?? '');
      if (!label) continue;
      labels.push(label);
      const normalized = label.toLowerCase();
      if (normalized === wantedLabel) {
        exact = index;
      } else if (normalized.includes(wantedLabel)) {
        partialCount += 1;
        if (partial === -1) {
          partial = index;
          partialLabel = label;
        }
      }
    }

    const nextSignature = labels.join('\n');
    if (nextSignature !== signature) {
      signature = nextSignature;
      stableSince = Date.now();
    }
    const stable = Date.now() - stableSince >= settleMs;

    // An exact label is unambiguous the moment it is visible.
    if (exact !== -1) {
      await options.nth(exact).click({ timeout: settings.readyTimeoutMs });
      await sleep(250);
      return;
    }
    if (stable && partialCount > 1) {
      throw new AdapterError(
        `${provider.label}: model "${wanted}" matches more than one option (${labels
          .map((label) => JSON.stringify(label))
          .join(', ')}); use one option's exact label in sites.${provider.id}.model`,
        provider.id,
      );
    }
    if (stable && partial !== -1) {
      // Sites often decorate labels ("Deep (latest)"); accept that only when
      // there is no exact match and the choice is unambiguous.
      logEvent({ event: 'model_partial_match', site: provider.id, wanted, matched: partialLabel });
      await options.nth(partial).click({ timeout: settings.readyTimeoutMs });
      await sleep(250);
      return;
    }
    if (Date.now() > deadline) {
      const offered = labels.length
        ? `page options: ${labels.map((label) => JSON.stringify(label)).join(', ')}`
        : 'no model options became visible';
      throw new AdapterError(
        `${provider.label}: model "${wanted}" was not offered by the page (${offered}); update selectors.model or sites.${provider.id}.model`,
        provider.id,
      );
    }
    // Menus animate and stage their options, so keep scanning instead of
    // counting once.
    await sleep(250);
  }
}

async function limitMessage(page: Page, selectors: ProviderSelectors): Promise<string | null> {
  const bannerSelector = joinSelectors(selectors.errorBanner);
  if (bannerSelector) {
    const banner = page.locator(bannerSelector).first();
    if (await banner.isVisible().catch(() => false)) {
      const text = (await banner.textContent({ timeout: 2_000 }).catch(() => '')) ?? '';
      return text.slice(0, 200) || 'error banner visible';
    }
  }
  const body = await page.evaluate(bodyTailFn).catch(() => '');
  const match = LIMIT_RE.exec(body ?? '');
  return match ? match[0] : null;
}

/**
 * Watches the last assistant message grow and yields deltas as they appear.
 *
 * Completion is detected in two ways:
 *  - the stop button was visible and has been gone for `STOP_GONE_GRACE_MS`, or
 *  - no stop selector / never seen, so the text must be unchanged for
 *    `settleMs` (the DeepSeek-style fallback).
 *
 * The grace period starts when the button disappears, not when the text last
 * changed: the final render often lands a beat after the button goes, and
 * reading the reply in between used to truncate the last chunk.
 *
 * Deltas are append-only, but the page's markdown is not: closing markers move
 * as text arrives. Only `stableStreamPrefix` of each snapshot is emitted, and if
 * the final reply still does not continue what was streamed, the request fails
 * with `StreamRewritten` instead of ending on a silently different answer.
 */
async function streamReply(
  page: Page,
  provider: ProviderConfig,
  runtime: ChatRuntime,
  repliesBefore: number,
  options: CompletionOptions,
): Promise<string> {
  const { settings, selectors } = runtime;
  const startedAt = Date.now();
  let lastChangeAt = startedAt;
  let lastCheckAt = 0;
  let lastText = '';
  let emitted = '';
  let sawGenerating = false;
  let stoppedAt: number | undefined;

  while (true) {
    if (options.signal?.aborted) {
      await stopGeneration(page, selectors);
      throw abortError();
    }

    const now = Date.now();
    if (now - lastCheckAt > 2_000) {
      lastCheckAt = now;
      await checkHuman(page, provider, selectors);
      const redirected = loginRedirect(provider, page.url());
      if (redirected) throw needsLogin(provider, redirected);
    }

    const text = (await countReplies(page, selectors)) > repliesBefore ? await replyText(page, selectors) : '';
    if (text && text !== lastText) {
      lastText = text;
      lastChangeAt = Date.now();
      if (options.onDelta && !settings.streamFinal) {
        const stable = stableStreamPrefix(text);
        if (stable.length > emitted.length && stable.startsWith(emitted)) {
          options.onDelta(stable.slice(emitted.length));
          emitted = stable;
        }
      }
    }

    const generating = await isGenerating(page, selectors);
    if (generating) {
      sawGenerating = true;
      stoppedAt = undefined;
    } else if (sawGenerating) {
      stoppedAt ??= Date.now();
    }
    if (lastText) {
      if (stoppedAt !== undefined && Date.now() - stoppedAt >= STOP_GONE_GRACE_MS) break;
      const stableFor = Date.now() - lastChangeAt;
      if (!sawGenerating && stableFor >= settings.settleMs) break;
    }

    if (!lastText && Date.now() - startedAt > settings.firstTokenTimeoutMs) {
      const limit = await limitMessage(page, selectors);
      if (limit) {
        throw new RateLimited(
          `${provider.label} appears to show a limit message (${JSON.stringify(limit)}). Not retrying; wait and try later.`,
          provider.id,
        );
      }
      throw new ResponseTimeout(
        `${provider.label}: no reply started within ${settings.firstTokenTimeoutMs}ms`,
        provider.id,
      );
    }
    if (Date.now() - startedAt > settings.maxResponseMs) {
      await stopGeneration(page, selectors);
      throw new ResponseTimeout(`${provider.label}: response exceeded ${settings.maxResponseMs}ms`, provider.id);
    }
    await sleep(settings.pollMs);
  }

  // A site that rewrites as it renders keeps everything held back, so the
  // client gets the finished answer in one delta and no rewrite can leak.
  if (settings.streamFinal) {
    if (lastText) options.onDelta?.(lastText);
    return lastText;
  }

  // The reply is final now: emit what was held back, or fail loudly if the page
  // rewrote text that was already streamed (SSE cannot take it back).
  if (!lastText.startsWith(emitted)) {
    throw new StreamRewritten(
      `${provider.label}: the page rewrote part of the reply after it was streamed, so the streamed text is wrong. Retry with "stream": false.`,
      provider.id,
    );
  }
  const tail = lastText.slice(emitted.length);
  if (tail) options.onDelta?.(tail);
  return lastText;
}

/**
 * Full flow against an already-open page, with an injected runtime. Exported so
 * tests can drive a mock chat page without a real provider or profile.
 */
export async function runChat(
  page: Page,
  provider: ProviderConfig,
  runtime: ChatRuntime,
  messages: ChatMessage[],
  options: CompletionOptions = {},
): Promise<string> {
  return runTurn(page, provider, runtime, flattenMessages(messages), options, true);
}

/** One turn on an already-open chat page (used by conversation affinity). */
export async function runTurn(
  page: Page,
  provider: ProviderConfig,
  runtime: ChatRuntime,
  prompt: string,
  options: CompletionOptions = {},
  open = false,
): Promise<string> {
  if (open) await openChat(page, provider, runtime.settings);
  await ensureReady(page, provider, runtime);
  if (open) await selectModel(page, provider, runtime);
  const repliesBefore = await countReplies(page, runtime.selectors);
  await sendPrompt(page, provider, runtime, prompt, options.attachments ?? []);
  return streamReply(page, provider, runtime, repliesBefore, options);
}

/** The newest user message, for turns that continue an existing chat. */
export function lastUserContent(messages: ChatMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === 'user') return messages[index].content;
  }
  return flattenMessages(messages);
}

export async function completeWithProvider(
  provider: ProviderConfig,
  messages: ChatMessage[],
  options: CompletionOptions = {},
): Promise<string> {
  noteRequest(provider.id, options.profile);
  try {
    if (options.signal?.aborted) throw abortError();
    if (options.conversationId) {
      const { page, fresh } = await conversationPage(provider.id, options.conversationId, options.profile);
      // A reused page already has the earlier files attached; re-uploading the
      // transcript's attachments would duplicate or overflow the site's input.
      options.attachments = attachmentsForTurn(messages, fresh);
      const prompt = fresh ? flattenMessages(messages) : lastUserContent(messages);
      return await runTurn(page, provider, runtimeFor(provider), prompt, options, fresh);
    }
    const page = await getPage(provider.id, options.profile);
    return await runChat(page, provider, runtimeFor(provider), messages, options);
  } catch (error) {
    if (error instanceof Cancelled) {
      if (options.conversationId) await resetConversation(provider.id, options.conversationId, options.profile);
      throw error;
    }
    if (error instanceof GatewayError) {
      // Capture before resetting: reset closes the page the artifacts come from.
      const artifacts = await captureArtifacts(provider.id, error.code, undefined, options.profile);
      if (options.conversationId) await resetConversation(provider.id, options.conversationId, options.profile);
      if (artifacts) error.message = `${error.message} [debug artifacts: ${artifacts}]`;
      throw error;
    }
    const artifacts = await captureArtifacts(provider.id, 'unexpected', undefined, options.profile);
    if (options.conversationId) await resetConversation(provider.id, options.conversationId, options.profile);
    await releaseBrowser(provider.id, options.profile);
    const detail = error instanceof Error ? `${error.name}: ${error.message.slice(0, 200)}` : String(error);
    throw new AdapterError(
      `${provider.label}: unexpected failure (${detail})${artifacts ? ` [debug artifacts: ${artifacts}]` : ''}`,
      provider.id,
    );
  } finally {
    if (shouldRecycle(provider.id, options.profile)) await releaseBrowser(provider.id, options.profile);
  }
}

export type ProviderCheck = {
  site: string;
  profile: string;
  status: string;
  message?: string;
  debug?: string | null;
};

/** Status probe used by `bun run check`, `doctor` and the debug endpoints. */
export async function checkProvider(provider: ProviderConfig, profile = 'default'): Promise<ProviderCheck> {
  const account = sanitizeProfile(profile);
  try {
    const runtime = runtimeFor(provider);
    const page = await getPage(provider.id, account);
    await openChat(page, provider, runtime.settings);
    await ensureReady(page, provider, runtime);
    return { site: provider.id, profile: account, status: 'ok' };
  } catch (error) {
    const code = error instanceof GatewayError ? error.code : 'error';
    const debug = await captureArtifacts(provider.id, code, undefined, account);
    return {
      site: provider.id,
      profile: account,
      status: code,
      message: error instanceof Error ? error.message : String(error),
      debug,
    };
  }
}

export async function selectorReport(provider: ProviderConfig, profile = 'default'): Promise<Record<string, unknown>> {
  const page = await getPage(provider.id, sanitizeProfile(profile));
  const runtime = runtimeFor(provider);
  const groups = Object.keys(runtime.selectors) as ProviderSelectorGroup[];
  const report = await probe(page, runtime.selectors, ...groups);
  return { ...report, _page: { url: page.url(), title: await page.title().catch(() => '') } };
}

export async function captureProvider(
  provider: ProviderConfig,
  reason: string,
  profile = 'default',
): Promise<string | null> {
  const account = sanitizeProfile(profile);
  const report = await selectorReport(provider, account).catch(() => undefined);
  return captureArtifacts(provider.id, reason, report, account);
}
