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

test('accepts the webai/ model prefix from webai-gateway clients', () => {
  assert.equal(resolveProvider('webai/gemini').id, 'gemini');
  assert.equal(resolveProvider('WEBAI/Claude').id, 'claude');
  assert.equal(resolveProvider('webai/gpt').id, 'chatgpt');
});

test('exposes all configured providers', () => {
  assert.ok(Object.keys(providers).length >= 10);
  assert.equal(resolveProvider('devin').label, 'Devin');
});

test('every provider has input, assistant and challenge selectors', () => {
  for (const provider of Object.values(providers)) {
    assert.ok(provider.selectors.input.length > 0, `${provider.id} input`);
    assert.ok(provider.selectors.assistant.length > 0, `${provider.id} assistant`);
    assert.ok(provider.selectors.humanChallenge.length > 0, `${provider.id} humanChallenge`);
    assert.ok(provider.hostSuffixes.length > 0, `${provider.id} hostSuffixes`);
  }
});

test('rejects unknown providers', () => {
  assert.throws(() => resolveProvider('unknown-provider'), /Unsupported provider/);
});
