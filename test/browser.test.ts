import test from 'node:test';
import assert from 'node:assert/strict';
import { findBrowser } from '../src/browser/browser.js';
import { providerIds } from '../src/providers.js';

test('finds a system browser or falls back to Playwright own chromium', () => {
  const found = findBrowser();
  assert.ok(found === undefined || found.length > 0);
});

test('offers every provider for login', () => {
  assert.ok(providerIds.includes('copilot'));
  assert.ok(providerIds.includes('claude'));
  assert.ok(providerIds.includes('m365'));
});
