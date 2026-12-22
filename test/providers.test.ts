import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCustomProvider,
  builtinProviderIds,
  providerIds,
  providers,
  registerCustomProviders,
  resolveProvider,
} from '../src/providers.js';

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

test('ships the free chat UIs that need no account', () => {
  for (const id of ['qwen', 'zai', 'kimi', 'brave', 'duckduckgo', 'lumo', 'google-ai-mode']) {
    assert.ok(providers[id], `${id} is registered`);
    assert.match(providers[id].url, /^https:\/\//);
  }
  assert.equal(resolveProvider('glm').id, 'zai');
  assert.equal(resolveProvider('Duck.ai').id, 'duckduckgo');
  assert.equal(resolveProvider('moonshot').id, 'kimi');
});

test('builds a custom provider from gateway.config.json', () => {
  const built = buildCustomProvider('notebooklm', {
    label: 'NotebookLM',
    url: 'https://notebooklm.google.com/',
    selectors: { input: ['textarea'], assistant: ['.response'] },
  });
  assert.ok(built.provider);
  assert.equal(built.provider?.id, 'notebooklm');
  assert.equal(built.provider?.custom, true);
  assert.deepEqual(built.provider?.hostSuffixes, ['notebooklm.google.com']);
  assert.ok(built.provider?.loginUrlPatterns.length);
  // Filler groups stay empty so `sites.<id>` overrides still have a slot.
  assert.deepEqual(built.provider?.selectors.send, []);
});

test('rejects unusable custom providers', () => {
  const cases: [string, unknown][] = [
    ['Bad Id', { url: 'https://x.test/', selectors: { input: ['textarea'], assistant: ['p'] } }],
    ['claude', { url: 'https://x.test/', selectors: { input: ['textarea'], assistant: ['p'] } }],
    ['mine', { url: 'http://x.test/', selectors: { input: ['textarea'], assistant: ['p'] } }],
    ['mine', { url: 'https://x.test/', selectors: { input: ['textarea'] } }],
    ['mine', { url: 'https://x.test/', selectors: { input: ['textarea'], assistant: ['p'], bogus: ['x'] } }],
    ['mine', { url: 'https://x.test/', selectors: { input: ['textarea'], assistant: 'p' } }],
  ];
  for (const [id, input] of cases) assert.equal(buildCustomProvider(id, input).provider, undefined, id);
});

test('registers custom providers without shadowing built-ins', () => {
  const before = providerIds().length;
  const built = buildCustomProvider('my-site', {
    url: 'https://chat.example.test/',
    selectors: { input: ['textarea'], assistant: ['main'] },
  });
  registerCustomProviders([built.provider!]);
  assert.equal(providerIds().length, before + 1);
  assert.equal(resolveProvider('my-site').label, 'my-site');
  assert.ok(builtinProviderIds.includes('claude'));
  registerCustomProviders([]);
  assert.equal(providerIds().length, before);
  assert.throws(() => resolveProvider('my-site'), /Unsupported provider/);
});
