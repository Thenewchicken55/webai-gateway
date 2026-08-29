import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server/routes.js';
import { config } from '../src/config.js';

test('reports health', async () => {
  const response = await createApp().request('/health');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 'ok', browser: 'persistent-playwright', authentication: 'disabled' });
});

test('lists configured models', async () => {
  const response = await createApp().request('/v1/models');
  const body = await response.json() as { data: { id: string }[] };
  assert.equal(response.status, 200);
  assert.ok(body.data.some(({ id }) => id === 'claude'));
  assert.ok(body.data.some(({ id }) => id === 'google-ai-studio'));
});

test('rejects malformed completion requests', async () => {
  const response = await createApp().request('/v1/chat/completions', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'copilot', messages: [] }),
  });
  assert.equal(response.status, 400);
  assert.equal((await response.json() as { error: { type: string } }).error.type, 'invalid_request_error');
});

test('rejects unsupported models before browser access', async () => {
  const response = await createApp().request('/v1/chat/completions', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'not-real', messages: [{ role: 'user', content: 'hello' }] }),
  });
  assert.equal(response.status, 400);
  assert.match((await response.json() as { error: { message: string } }).error.message, /Unsupported provider/);
});

test('accepts tool messages and array text content before browser access', async () => {
  const response = await createApp().request('/v1/chat/completions', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'not-real', messages: [
      { role: 'tool', content: [{ type: 'text', text: 'tool output' }] },
      { role: 'developer', content: 'instructions' },
    ] }),
  });
  assert.equal(response.status, 400);
  assert.match((await response.json() as { error: { message: string } }).error.message, /Unsupported provider/);
});

test('rejects overlong messages', async () => {
  const response = await createApp().request('/v1/chat/completions', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'copilot', messages: [{ role: 'user', content: 'x'.repeat(config.maxMessageChars + 1) }] }),
  });
  assert.equal(response.status, 400);
});
