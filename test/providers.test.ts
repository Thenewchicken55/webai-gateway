import test from 'node:test';
import assert from 'node:assert/strict';
import { providers, resolveProvider } from '../src/providers.js';

test('resolves provider aliases', () => {
  assert.equal(resolveProvider('GPT').id, 'chatgpt');
  assert.equal(resolveProvider('google-ai-studio').id, 'google-ai-studio');
  assert.equal(resolveProvider('microsoft_copilot').id, 'copilot');
});

test('resolves Microsoft 365 Copilot aliases', () => {
  for (const alias of ['m365', 'ms365', 'microsoft-365', 'copilot-enterprise', 'copilot-chat', 'enterprise']) {
    const provider = resolveProvider(alias);
    assert.equal(provider.id, 'm365');
    assert.equal(provider.url, 'https://m365.cloud.microsoft/chat/');
  }
});

test('exposes all configured providers', () => {
  assert.ok(Object.keys(providers).length >= 10);
  assert.equal(resolveProvider('devin').label, 'Devin');
});

test('rejects unknown providers', () => {
  assert.throws(() => resolveProvider('unknown-provider'), /Unsupported provider/);
});
