import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { AdapterError, NeedsHuman, NeedsLogin, RateLimited, ResponseTimeout, StreamRewritten } from '../src/errors.js';
import { buildProviderSettings } from '../src/config.js';
import { runChat, runTurn, type ChatRuntime } from '../src/browser/web-ai.js';
import { writeArtifacts } from '../src/browser/debug.js';
import { findBrowser, waitForLogin } from '../src/browser/browser.js';
import type { ProviderConfig, ProviderSelectors } from '../src/providers.js';

declare const Bun: {
  serve(options: { hostname: string; port: number; fetch: (request: Request) => Response | Promise<Response> }): {
    port: number;
    stop(force?: boolean): void;
  };
};

const fixture = readFileSync(new URL('./fixtures/mock-chat.html', import.meta.url), 'utf8');

const browserPath = (() => {
  try {
    return findBrowser();
  } catch {
    return undefined;
  }
})();
const browserAvailable = browserPath !== undefined || existsSync(chromium.executablePath());

const selectors = (overrides: Partial<ProviderSelectors> = {}): ProviderSelectors => ({
  input: ['#composer'],
  send: ['#send'],
  stop: ['#stop'],
  assistant: ['#log .assistant'],
  loggedOut: ['#signin'],
  loggedIn: ['#app'],
  humanChallenge: ['#challenge'],
  errorBanner: ['#error'],
  modelOpen: [],
  model: [],
  fileInput: [],
  ...overrides,
});

const mockProvider = (url: string, overrides: Partial<ProviderSelectors> = {}): ProviderConfig => ({
  id: 'copilot',
  label: 'Mock chat',
  url,
  hostSuffixes: ['127.0.0.1'],
  loginUrlPatterns: [],
  selectors: selectors(overrides),
});

const runtimeWith = (
  overrides: Partial<ProviderSelectors> = {},
  settings: Partial<ChatRuntime['settings']> = {},
): ChatRuntime => {
  const effective = selectors(overrides);
  const base: ChatRuntime['settings'] = {
    enabled: true,
    headless: true,
    minDelayMs: 0,
    maxQueue: 8,
    readyTimeoutMs: 3_000,
    uploadTimeoutMs: 3_000,
    firstTokenTimeoutMs: 2_000,
    maxResponseMs: 10_000,
    settleMs: 250,
    pollMs: 40,
    maxRequestsPerBrowser: 100,
    streamFinal: false,
    selectors: effective,
  };
  return { selectors: effective, settings: { ...base, ...settings } };
};

const startServer = () =>
  Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === '/chat') return new Response(fixture, { headers: { 'content-type': 'text/html' } });
      return new Response('not found', { status: 404 });
    },
  });

test('drives a mock chat page through the real adapter', { skip: !browserAvailable, timeout: 180_000 }, async () => {
  const server = startServer();
  const base = `http://127.0.0.1:${server.port}`;
  const profile = mkdtempSync(path.join(tmpdir(), 'webai-mock-'));
  const context = await chromium.launchPersistentContext(profile, {
    headless: true,
    ...(browserPath ? { executablePath: browserPath } : {}),
  });
  try {
    // Incremental streaming, deltas concatenating to the final text.
    {
      const page = await context.newPage();
      const deltas: string[] = [];
      const answer = await runChat(
        page,
        mockProvider(`${base}/chat?mode=stream`),
        runtimeWith({}, { firstTokenTimeoutMs: 10_000 }),
        [{ role: 'user', content: 'hi' }],
        {
          onDelta: (delta) => deltas.push(delta),
        },
      );
      assert.equal(answer, 'Hello there, world!');
      assert.equal(deltas.join(''), answer);
      assert.ok(deltas.length > 1, `expected several deltas, got ${JSON.stringify(deltas)}`);
      await page.close();
    }

    // Final markdown rewrite after the first partial delta.
    {
      const page = await context.newPage();
      const deltas: string[] = [];
      const answer = await runChat(
        page,
        mockProvider(`${base}/chat?mode=rewrite`),
        runtimeWith(),
        [{ role: 'user', content: 'code' }],
        {
          onDelta: (delta) => deltas.push(delta),
        },
      );
      assert.match(answer, /```js\nconst x = 1;\n```/);
      assert.equal(deltas.join(''), answer);
      await page.close();
    }

    // Markdown that re-renders while streaming: closing ** and ``` move as text grows.
    // Before the fix the joined deltas froze at "Hello **wor**" while the answer was "Hello **world**".
    {
      const page = await context.newPage();
      const deltas: string[] = [];
      const answer = await runChat(
        page,
        mockProvider(`${base}/chat?mode=markup`),
        runtimeWith({}, { firstTokenTimeoutMs: 10_000 }),
        [{ role: 'user', content: 'hi' }],
        { onDelta: (delta) => deltas.push(delta) },
      );
      assert.equal(answer, 'Hello **world**\n\n```js\nconst x = 1;\n```');
      assert.equal(deltas.join(''), answer);
      assert.ok(deltas.length > 1, `expected incremental deltas, got ${JSON.stringify(deltas)}`);
      await page.close();
    }

    // A page that replaces already-streamed text fails loudly instead of ending on the wrong answer.
    {
      const page = await context.newPage();
      const deltas: string[] = [];
      await assert.rejects(
        () =>
          runChat(page, mockProvider(`${base}/chat?mode=replace`), runtimeWith(), [{ role: 'user', content: 'hi' }], {
            onDelta: (delta) => deltas.push(delta),
          }),
        (error: unknown) => error instanceof StreamRewritten && error.code === 'stream_rewritten',
      );
      assert.equal(deltas.join(''), 'first draft');
      await page.close();
    }

    // The same rewrite without streaming is just the final answer.
    {
      const page = await context.newPage();
      const answer = await runChat(page, mockProvider(`${base}/chat?mode=replace`), runtimeWith(), [
        { role: 'user', content: 'hi' },
      ]);
      assert.equal(answer, 'second answer');
      await page.close();
    }

    // sites.<id>.model from the config file reaches the picker (config -> runtime -> page).
    {
      const page = await context.newPage();
      const picker = { modelOpen: ['#models-button'], model: ['#models .option'] };
      const provider = mockProvider(`${base}/chat?mode=model`, picker);
      const settings = {
        ...buildProviderSettings(provider, { model: ' Deep ', settleMs: 200, pollMs: 40, readyTimeoutMs: 3_000 }),
        headless: true,
      };
      const answer = await runChat(page, provider, { settings, selectors: settings.selectors }, [
        { role: 'user', content: 'hi' },
      ]);
      assert.equal(settings.model, 'Deep');
      assert.equal(answer, 'model:Deep');
      await page.close();
    }

    // Optional model picker: the configured option is selected before sending.
    // "Deep Pro" is listed first, so a substring match would click the wrong
    // option; the exact label must win.
    {
      const page = await context.newPage();
      const picker = { modelOpen: ['#models-button'], model: ['#models .option'] };
      await runChat(
        page,
        mockProvider(`${base}/chat?mode=instant`, picker),
        runtimeWith(picker, { model: 'Deep', settleMs: 200 }),
        [{ role: 'user', content: 'hi' }],
      );
      assert.equal((await page.locator('#selected-model').textContent())?.trim(), 'model:Deep');
      await page.close();
    }

    // A unique substring still works for decorated labels ("Deep Pro").
    {
      const page = await context.newPage();
      const picker = { modelOpen: ['#models-button'], model: ['#models .option'] };
      await runChat(
        page,
        mockProvider(`${base}/chat?mode=instant`, picker),
        runtimeWith(picker, { model: 'Pro', settleMs: 200 }),
        [{ role: 'user', content: 'hi' }],
      );
      assert.equal((await page.locator('#selected-model').textContent())?.trim(), 'model:Deep Pro');
      await page.close();
    }

    // A picker that renders in stages: "Deep Pro" appears first and the exact
    // "Deep" only a beat later. The substring match must not be clicked before
    // the options stop changing, or the wrong model is selected.
    {
      const page = await context.newPage();
      const picker = { modelOpen: ['#models-button'], model: ['#models .option'] };
      const answer = await runChat(
        page,
        mockProvider(`${base}/chat?mode=staged`, picker),
        runtimeWith(picker, { model: 'Deep', settleMs: 200 }),
        [{ role: 'user', content: 'hi' }],
      );
      assert.equal((await page.locator('#selected-model').textContent())?.trim(), 'model:Deep');
      assert.equal(answer, 'model:Deep');
      await page.close();
    }

    // An ambiguous substring is an error, not a coin flip between options.
    {
      const page = await context.newPage();
      const picker = { modelOpen: ['#models-button'], model: ['#models .option'] };
      await assert.rejects(
        () =>
          runChat(page, mockProvider(`${base}/chat?mode=instant`, picker), runtimeWith(picker, { model: 'D' }), [
            { role: 'user', content: 'hi' },
          ]),
        (error: unknown) =>
          error instanceof AdapterError &&
          /matches more than one option/.test(error.message) &&
          /Deep Pro/.test(error.message),
      );
      await page.close();
    }

    // A configured model without selectors is a configuration error, not silence.
    {
      const page = await context.newPage();
      await assert.rejects(
        () =>
          runChat(page, mockProvider(`${base}/chat?mode=instant`), runtimeWith({}, { model: 'Nope' }), [
            { role: 'user', content: 'hi' },
          ]),
        (error: unknown) => error instanceof AdapterError && /model selectors/.test(error.message),
      );
      await page.close();
    }

    // Conversation affinity: later turns reuse the page and keep the log.
    {
      const page = await context.newPage();
      const provider = mockProvider(`${base}/chat?mode=instant`);
      const runtime = runtimeWith({}, { settleMs: 200 });
      await page.goto(`${base}/chat?mode=instant`, { waitUntil: 'domcontentloaded' });
      const first = await runTurn(page, provider, runtime, 'first question');
      const second = await runTurn(page, provider, runtime, 'second question');
      assert.equal(first, 'Hello there, world!');
      assert.equal(second, 'Hello there, world!');
      assert.equal(await page.locator('#log .user').count(), 2);
      assert.equal(await page.locator('#log .assistant').count(), 2);
      await page.close();
    }

    // No stop selector: falls back to the settle window instead of hanging.
    {
      const page = await context.newPage();
      const answer = await runChat(
        page,
        mockProvider(`${base}/chat?mode=instant`, { stop: [] }),
        runtimeWith({ stop: [] }),
        [{ role: 'user', content: 'hi' }],
      );
      assert.equal(answer, 'Hello there, world!');
      await page.close();
    }

    // Login wall.
    {
      const page = await context.newPage();
      await assert.rejects(
        () => runChat(page, mockProvider(`${base}/chat?mode=wall`), runtimeWith(), [{ role: 'user', content: 'hi' }]),
        (error: unknown) => error instanceof NeedsLogin && error.code === 'needs_login' && error.status === 503,
      );
      await page.close();
    }

    // Login verification used by `bun run login`: same selectors, real page.
    {
      const page = await context.newPage();
      const provider = mockProvider(`${base}/chat?mode=stream`);
      await page.goto(`${base}/chat?mode=stream`, { waitUntil: 'domcontentloaded' });
      assert.deepEqual(await waitForLogin(page, provider, 2_000, 0), { ok: true });
      await page.goto(`${base}/chat?mode=wall`, { waitUntil: 'domcontentloaded' });
      const wall = await waitForLogin(page, provider, 2_000, 0);
      assert.equal(wall.ok, false);
      if (!wall.ok) assert.match(wall.detail, /sign-in wall/);
      await page.close();
    }

    // Captcha/challenge.
    {
      const page = await context.newPage();
      await assert.rejects(
        () =>
          runChat(page, mockProvider(`${base}/chat?mode=challenge`), runtimeWith(), [{ role: 'user', content: 'hi' }]),
        (error: unknown) => error instanceof NeedsHuman && error.code === 'needs_human',
      );
      await page.close();
    }

    // Site-side limit message becomes 429 rate_limited, without retrying.
    {
      const page = await context.newPage();
      await assert.rejects(
        () =>
          runChat(page, mockProvider(`${base}/chat?mode=limit`), runtimeWith({}, { firstTokenTimeoutMs: 600 }), [
            { role: 'user', content: 'hi' },
          ]),
        (error: unknown) => error instanceof RateLimited && /limit/i.test(error.message),
      );
      await page.close();
    }

    // No reply at all: 504 response_timeout.
    {
      const page = await context.newPage();
      await assert.rejects(
        () =>
          runChat(page, mockProvider(`${base}/chat?mode=silent`), runtimeWith({}, { firstTokenTimeoutMs: 400 }), [
            { role: 'user', content: 'hi' },
          ]),
        (error: unknown) => error instanceof ResponseTimeout && error.code === 'response_timeout',
      );
      await page.close();
    }

    // Failure artifacts are written from the live page.
    {
      const page = await context.newPage();
      await page.goto(`${base}/chat`, { waitUntil: 'domcontentloaded' });
      const debugDir = mkdtempSync(path.join(tmpdir(), 'webai-debug-'));
      const dir = await writeArtifacts(page, 'copilot', 'unit test', { demo: true }, debugDir);
      assert.ok(dir);
      assert.ok(existsSync(path.join(dir, 'screenshot.png')));
      assert.ok(existsSync(path.join(dir, 'dom.html')));
      assert.ok(existsSync(path.join(dir, 'meta.json')));
      const meta = JSON.parse(readFileSync(path.join(dir, 'meta.json'), 'utf8')) as {
        site: string;
        reason: string;
        selectors?: unknown;
      };
      assert.equal(meta.site, 'copilot');
      assert.equal(meta.reason, 'unit test');
      assert.deepEqual(meta.selectors, { demo: true });
      rmSync(debugDir, { recursive: true, force: true });
      await page.close();
    }
  } finally {
    await context.close();
    server.stop(true);
    rmSync(profile, { recursive: true, force: true });
  }
});

test('uploads attachments before sending the prompt', { skip: !browserAvailable, timeout: 120_000 }, async () => {
  const server = startServer();
  const base = `http://127.0.0.1:${server.port}`;
  const profile = mkdtempSync(path.join(tmpdir(), 'webai-upload-'));
  const context = await chromium.launchPersistentContext(profile, {
    headless: true,
    ...(browserPath ? { executablePath: browserPath } : {}),
  });
  try {
    const page = await context.newPage();
    const answer = await runChat(
      page,
      mockProvider(`${base}/chat?mode=instant`),
      runtimeWith({ fileInput: ['#file-input'] }),
      [{ role: 'user', content: 'see the note [attached: notes.txt]' }],
      { attachments: [{ name: 'notes.txt', mime: 'text/plain', data: Buffer.from('hello') }] },
    );
    assert.equal(answer, 'Hello there, world!');
    const uploaded = (await page.locator('#log .upload').textContent()) ?? '';
    assert.equal(uploaded.trim(), 'notes.txt');
    await page.close();

    // A provider with no file input refuses the upload instead of dropping it.
    const refusing = await context.newPage();
    await assert.rejects(
      runChat(
        refusing,
        mockProvider(`${base}/chat?mode=instant`),
        runtimeWith({ fileInput: [] }),
        [{ role: 'user', content: 'see the note' }],
        { attachments: [{ name: 'notes.txt', mime: 'text/plain', data: Buffer.from('hello') }] },
      ),
      /no file input/,
    );
    await refusing.close();
  } finally {
    await context.close();
    server.stop(true);
    rmSync(profile, { recursive: true, force: true });
  }
});

test('streamFinal delivers a self-rewriting reply as one chunk', {
  skip: !browserAvailable,
  timeout: 120_000,
}, async () => {
  const server = startServer();
  const base = `http://127.0.0.1:${server.port}`;
  const profile = mkdtempSync(path.join(tmpdir(), 'webai-final-'));
  const context = await chromium.launchPersistentContext(profile, {
    headless: true,
    ...(browserPath ? { executablePath: browserPath } : {}),
  });
  try {
    const page = await context.newPage();
    const deltas: string[] = [];
    // Same page mode that fails with stream_rewritten when emitted incrementally.
    const answer = await runChat(
      page,
      mockProvider(`${base}/chat?mode=rewrite`),
      runtimeWith({}, { streamFinal: true }),
      [{ role: 'user', content: 'code' }],
      { onDelta: (delta) => deltas.push(delta) },
    );
    assert.equal(deltas.join(''), answer);
    assert.equal(deltas.length, 1);
    await page.close();
  } finally {
    await context.close();
    server.stop(true);
    rmSync(profile, { recursive: true, force: true });
  }
});
