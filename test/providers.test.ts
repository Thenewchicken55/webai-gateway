import test from 'node:test';
import assert from 'node:assert/strict';
import { providers, resolveProvider } from '../src/providers.js';

test('resolves provider aliases', () => {
  assert.equal(resolveProvider('GPT').id, 'chatgpt');
  assert.equal(resolveProvider('google-ai-studio').id, 'google-ai-studio');
  assert.equal(resolveProvider('microsoft_copilot').id, 'copilot');
});

test('exposes all configured providers', () => {
  assert.ok(Object.keys(providers).length >= 9);
  assert.equal(resolveProvider('devin').label, 'Devin');
});

test('rejects unknown providers', () => {
  assert.throws(() => resolveProvider('unknown-provider'), /Unsupported provider/);
});
