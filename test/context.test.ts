import test from 'node:test';
import assert from 'node:assert/strict';
import { availableProviderNames } from '../src/browser/context.js';

test('login provider list includes Copilot and excludes no configured providers', () => {
  assert.match(availableProviderNames, /copilot/);
  assert.match(availableProviderNames, /claude/);
});
