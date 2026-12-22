import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, reconcileRunners } from '../src/server/routes.js';
import { config } from '../src/config.js';
import { NeedsHuman, RateLimited } from '../src/errors.js';
import { clearRoutingState } from '../src/router.js';
import { buildCustomProvider, providers, registerCustomProviders } from '../src/providers.js';
import { resetMetrics } from '../src/metrics.js';

test('generates and echoes request ids', async () => {
  const generated = await createApp().request('/health');
  assert.match(generated.headers.get('x-request-id') ?? '', /^req_[0-9a-f]{20}$/);
  const echoed = await createApp().request('/health', { headers: { 'x-request-id': 'client-123' } });
  assert.equal(echoed.headers.get('x-request-id'), 'client-123');
});

test('reports health', async () => {
  const response = await createApp().request('/health');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    status: 'ok',
    browser: 'persistent-playwright',
    authentication: 'disabled',
    providers: Object.keys(providers).length,
    busy: 0,
  });
});

test('answers the healthz alias', async () => {
  const response = await createApp().request('/healthz');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
});

test('lists enabled models', async () => {
  const response = await createApp().request('/v1/models');
  const body = (await response.json()) as { data: { id: string }[] };
  assert.equal(response.status, 200);
  assert.ok(body.data.some(({ id }) => id === 'claude'));
  assert.ok(body.data.some(({ id }) => id === 'google-ai-studio'));
  assert.ok(body.data.some(({ id }) => id === 'm365'));
});

test('rejects malformed completion requests', async () => {
  const response = await createApp().request('/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'copilot', messages: [] }),
  });
  assert.equal(response.status, 400);
  assert.equal(((await response.json()) as { error: { type: string } }).error.type, 'invalid_request_error');
});

test('rejects unsupported models before browser access', async () => {
  const response = await createApp().request('/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'not-real', messages: [{ role: 'user', content: 'hello' }] }),
  });
  assert.equal(response.status, 400);
  assert.match(((await response.json()) as { error: { message: string } }).error.message, /Unsupported provider/);
});

test('accepts webai/ prefixed models before browser access', async () => {
  const response = await createApp().request('/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'webai/not-real', messages: [{ role: 'user', content: 'hello' }] }),
  });
  assert.equal(response.status, 400);
  assert.match(((await response.json()) as { error: { message: string } }).error.message, /Unsupported provider/);
});

test('accepts tool messages and array text content before browser access', async () => {
  const response = await createApp().request('/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'not-real',
      messages: [
        { role: 'tool', content: [{ type: 'text', text: 'tool output' }] },
        { role: 'developer', content: 'instructions' },
      ],
    }),
  });
  assert.equal(response.status, 400);
  assert.match(((await response.json()) as { error: { message: string } }).error.message, /Unsupported provider/);
});

test('rejects tool requests instead of silently ignoring them', async () => {
  const response = await createApp().request('/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'copilot',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [{ type: 'function', function: { name: 'read_file' } }],
    }),
  });
  assert.equal(response.status, 400);
  const body = (await response.json()) as { error: { code: string; message: string } };
  assert.equal(body.error.code, 'unsupported_feature');
  assert.match(body.error.message, /tool|function/i);
});

test('rejects overlong messages', async () => {
  const response = await createApp().request('/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'copilot',
      messages: [{ role: 'user', content: 'x'.repeat(config.maxMessageChars + 1) }],
    }),
  });
  assert.equal(response.status, 400);
});

const misconfigured = { mode: 'misconfigured' as const, reason: 'API_KEY_FILE=/x could not be read (ENOENT).' };

test('a misconfigured key file rejects API and debug routes instead of opening them', async () => {
  const app = createApp({ auth: misconfigured });
  for (const target of ['/v1/models', '/debug/conversations', '/debug/sites']) {
    const response = await app.request(target, { headers: { authorization: 'Bearer anything' } });
    assert.equal(response.status, 503, target);
    assert.equal(((await response.json()) as { error: { code: string } }).error.code, 'auth_misconfigured');
  }
  const health = (await (await app.request('/health')).json()) as { authentication: string };
  assert.equal(health.authentication, 'misconfigured');
});

test('a configured key is required on API and debug routes', async () => {
  const app = createApp({ auth: { mode: 'required', key: 'sekret' } });
  assert.equal((await app.request('/v1/models')).status, 401);
  assert.equal((await app.request('/debug/conversations')).status, 401);
  assert.equal((await app.request('/v1/models', { headers: { authorization: 'Bearer sekret' } })).status, 200);
  assert.equal((await app.request('/debug/conversations', { headers: { 'x-api-key': 'sekret' } })).status, 200);
});

test('debug routes refuse to touch a page while a completion runs', async () => {
  let finish!: (value: string) => void;
  let started!: () => void;
  const running = new Promise<void>((resolve) => {
    started = resolve;
  });
  const app = createApp({
    complete: () => {
      started();
      return new Promise<string>((resolve) => {
        finish = resolve;
      });
    },
  });
  const completion = app.request('/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'copilot', messages: [{ role: 'user', content: 'hi' }] }),
  });
  await running;
  for (const [method, target] of [
    ['POST', '/debug/copilot/check'],
    ['GET', '/debug/copilot/selectors'],
    ['POST', '/debug/copilot/capture'],
    ['POST', '/debug/copilot/release'],
    ['DELETE', '/debug/conversations/copilot/abc'],
  ]) {
    const response = await app.request(target, { method });
    assert.equal(response.status, 400, target);
    assert.match(((await response.json()) as { error: { message: string } }).error.message, /busy/);
  }
  finish('done');
  const body = (await (await completion).json()) as { choices: { message: { content: string } }[] };
  assert.equal(body.choices[0].message.content, 'done');
});

test('auto fails over to the next provider after a usage limit', async () => {
  clearRoutingState();
  const calls: string[] = [];
  const app = createApp({
    complete: async (provider) => {
      calls.push(provider.id);
      if (provider.id !== 'gemini') throw new RateLimited('usage limit reached', provider.id);
      return 'answered by gemini';
    },
  });
  const response = await app.request('/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hello' }] }),
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-webai-provider'), 'gemini');
  assert.ok(calls.length > 1, 'it should have tried more than one provider');
  const body = (await response.json()) as { choices: { message: { content: string } }[] };
  assert.equal(body.choices[0].message.content, 'answered by gemini');
  clearRoutingState();
});

test('a named model continues on another provider when it is limited', async () => {
  clearRoutingState();
  const calls: string[] = [];
  const app = createApp({
    complete: async (provider) => {
      calls.push(provider.id);
      if (provider.id === 'claude') throw new RateLimited('usage limit reached', provider.id);
      return 'other';
    },
  });
  const response = await app.request('/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'claude', messages: [{ role: 'user', content: 'hello' }] }),
  });
  assert.equal(response.status, 200);
  assert.equal(calls[0], 'claude');
  assert.ok(calls.length > 1);
  assert.notEqual(response.headers.get('x-webai-provider'), 'claude');
  clearRoutingState();
});

test('streaming fails over before the first delta', async () => {
  clearRoutingState();
  const app = createApp({
    complete: async (provider, _messages, options) => {
      if (provider.id !== 'gemini') throw new NeedsHuman('challenge', provider.id);
      options.onDelta?.('hello ');
      options.onDelta?.('world');
      return 'hello world';
    },
  });
  const response = await app.request('/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'auto', stream: true, messages: [{ role: 'user', content: 'hello' }] }),
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-webai-provider'), 'gemini');
  const text = await response.text();
  assert.match(text, /hello /);
  assert.match(text, /\[DONE\]/);
  clearRoutingState();
});

test('turns image parts into uploads for the provider', async () => {
  let seen: { name: string; mime: string; size: number }[] | undefined;
  let prompt = '';
  const app = createApp({
    complete: async (_provider, messages, options) => {
      seen = options.attachments?.map((attachment) => ({
        name: attachment.name,
        mime: attachment.mime,
        size: attachment.data.length,
      }));
      prompt = messages[0]?.content ?? '';
      return 'ok';
    },
  });
  const response = await app.request('/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'claude',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'what is this?' },
            { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } },
            { type: 'image_url', image_url: { url: 'https://example.com/shot.png' } },
          ],
        },
      ],
    }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(seen, [{ name: 'image-1.png', mime: 'image/png', size: 8 }]);
  assert.match(prompt, /what is this\?/);
  assert.match(prompt, /\[attached: image-1\.png\]/);
  assert.match(prompt, /remote URLs are not downloaded/);
});

test('rejects attachments over the size limit', async () => {
  const app = createApp({ complete: async () => 'never' });
  const limit = config.maxUploadBytes;
  config.maxUploadBytes = 16;
  const oversized = Buffer.alloc(64, 1).toString('base64');
  const response = await app.request('/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'claude',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'big' },
            { type: 'image_url', image_url: { url: `data:image/png;base64,${oversized}` } },
          ],
        },
      ],
    }),
  });
  config.maxUploadBytes = limit;
  assert.equal(response.status, 400);
  assert.match(((await response.json()) as { error: { message: string } }).error.message, /Attachments rejected/);
});

test('serves the built-in chat page to browsers and JSON to clients', async () => {
  const app = createApp();
  const page = await app.request('/ui');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type') ?? '', /text\/html/);
  assert.match(await page.text(), /webai-gateway/);

  const browser = await app.request('/', { headers: { accept: 'text/html,application/xhtml+xml' } });
  assert.match(browser.headers.get('content-type') ?? '', /text\/html/);

  const client = await app.request('/');
  const body = (await client.json()) as { name: string; endpoints: string[] };
  assert.equal(body.name, 'webai-gateway');
  assert.ok(body.endpoints.includes('/ui'));
});

test('/metrics counts completions, codes and latency without message content', async () => {
  resetMetrics();
  const app = createApp({
    complete: async (provider) => {
      if (provider.id === 'copilot') throw new RateLimited('limited', provider.id);
      await new Promise((resolve) => setTimeout(resolve, 15));
      return 'done';
    },
  });
  // First request: copilot fails, m365 answers.
  await app.request('/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hello' }] }),
  });
  const response = await app.request('/metrics');
  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    requests: number;
    ok: number;
    errors: number;
    sites: Record<string, { ok: number; codes: Record<string, number>; ms: { p50: number | null } }>;
  };
  assert.equal(body.requests, 2);
  assert.equal(body.ok, 1);
  assert.equal(body.errors, 1);
  const latency = body.sites.m365.ms.p50;
  assert.ok(latency !== null && latency >= 10, 'latency should be recorded');
  assert.equal(body.sites.copilot.codes.rate_limited, 1);
  resetMetrics();
});

test('/metrics is auth-gated like /debug', async () => {
  const app = createApp({ auth: { mode: 'required', key: 'sekret' } });
  assert.equal((await app.request('/metrics')).status, 401);
  assert.equal((await app.request('/metrics', { headers: { authorization: 'Bearer sekret' } })).status, 200);
});

test('completion logs never contain message or reply text', async () => {
  const sentinel = `SECRET-${Math.random().toString(36).slice(2)}`;
  const answer = `ANSWER-${Math.random().toString(36).slice(2)}`;
  const app = createApp({ complete: async () => answer });
  const originalLevel = config.logLevel;
  config.logLevel = 'info';
  const original = process.stdout.write.bind(process.stdout);
  const lines: string[] = [];
  process.stdout.write = ((chunk: unknown) => {
    lines.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  try {
    const response = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'claude', messages: [{ role: 'user', content: `tell me ${sentinel}` }] }),
    });
    assert.equal(response.status, 200);
  } finally {
    process.stdout.write = original;
    config.logLevel = originalLevel;
  }
  assert.ok(
    lines.some((line) => line.includes('completion')),
    'the completion log line should have been written',
  );
  const all = lines.join('\n');
  assert.ok(!all.includes(sentinel), 'prompt text leaked into the logs');
  assert.ok(!all.includes(answer), 'reply text leaked into the logs');
});

test('remote images are fetched through the injected fetcher', async () => {
  const app = createApp({
    complete: async (_provider, messages, options) => {
      assert.equal(options.attachments?.length, 1);
      assert.match(messages[0].content, /\[attached: image-1\.png\]/);
      return 'saw it';
    },
    remoteFetch: (async () =>
      new Response(Buffer.from([9, 9, 9]), { status: 200, headers: { 'content-type': 'image/png' } })) as typeof fetch,
  });
  const originalAllow = config.allowRemoteImages;
  config.allowRemoteImages = true;
  try {
    const response = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'claude',
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'what is this?' },
              { type: 'image_url', image_url: { url: 'https://example.com/pic.png' } },
            ],
          },
        ],
      }),
    });
    assert.equal(response.status, 200);
    assert.equal(
      ((await response.json()) as { choices: { message: { content: string } }[] }).choices[0].message.content,
      'saw it',
    );
  } finally {
    config.allowRemoteImages = originalAllow;
  }
});

test('a re-registered custom provider re-points its runner', { timeout: 20_000 }, async () => {
  const make = (url: string) =>
    buildCustomProvider('reload-test', {
      url,
      selectors: { input: ['textarea'], assistant: ['main'] },
    }).provider!;
  try {
    registerCustomProviders([make('https://one.example.test/')]);
    const urls: string[] = [];
    const app = createApp({
      complete: async (provider) => {
        urls.push(provider.url);
        return 'ok';
      },
    });
    for (const url of ['https://one.example.test/', 'https://two.example.test/']) {
      registerCustomProviders([make(url)]);
      const response = await app.request('/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'reload-test', messages: [{ role: 'user', content: 'hi' }] }),
      });
      assert.equal(response.status, 200, url);
    }
    assert.deepEqual(urls, ['https://one.example.test/', 'https://two.example.test/']);
    // A retired custom provider disappears from /debug/sites instead of
    // throwing when its settings are read.
    registerCustomProviders([]);
    await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'reload-test', messages: [{ role: 'user', content: 'hi' }] }),
    });
    const sites = (await (await app.request('/debug/sites')).json()) as Record<string, unknown>;
    assert.equal(sites['reload-test'], undefined);
  } finally {
    registerCustomProviders([]);
  }
});

test('reconcile keeps a runner with work in flight and retires idle ones', () => {
  const runners = new Map();
  const provider = providers.copilot;
  const removed = buildCustomProvider('gone', {
    url: 'https://gone.example.test/',
    selectors: { input: ['textarea'], assistant: ['main'] },
  }).provider!;
  const busy = { provider: removed, busy: true, depth: 0 };
  const idle = { provider: removed, busy: false, depth: 0 };
  runners.set('gone-busy', busy);
  runners.set('gone-idle', idle);
  runners.set('copilot', { provider, busy: false, depth: 0 });

  reconcileRunners(runners, providers, (id) => provider.id === id || id === 'copilot');
  assert.ok(runners.has('gone-busy'), 'a draining runner must survive');
  assert.ok(!runners.has('gone-idle'), 'an idle runner for a removed provider is retired');
  assert.ok(runners.has('copilot'));

  // Once the draining runner finishes, the next reconcile retires it.
  busy.busy = false;
  reconcileRunners(runners, providers, (id) => id === 'copilot');
  assert.ok(!runners.has('gone-busy'));
});
