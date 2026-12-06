import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server/routes.js';
import { config } from '../src/config.js';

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
