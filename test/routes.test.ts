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
