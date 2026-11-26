import test from 'node:test';
import assert from 'node:assert/strict';
import { config, providerConfig } from '../src/config.js';

test('uses safe localhost defaults', () => {
  assert.equal(config.host, '127.0.0.1');
  assert.ok(config.port > 0);
  assert.ok(config.maxBodyBytes > 0);
  assert.ok(config.maxMessages > 0);
  assert.ok(config.composerMaxChars > 0);
});

test('gives every provider usable per-site defaults', () => {
  const settings = providerConfig('claude');
  assert.equal(settings.enabled, true);
  assert.ok(settings.minDelayMs >= 0);
  assert.ok(settings.maxQueue >= 1);
  assert.ok(settings.settleMs > 0);
  assert.ok(settings.selectors.input.length > 0);
  assert.ok(settings.selectors.assistant.length > 0);
});
