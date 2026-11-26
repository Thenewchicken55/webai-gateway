import test from 'node:test';
import assert from 'node:assert/strict';
import { noteRequest, shouldRecycle } from '../src/browser/browser.js';

test('counts requests per provider and recycles at the limit', () => {
  const id = 'devin';
  const limit = noteRequest(id) + 1;
  assert.equal(shouldRecycle(id, limit), false);
  noteRequest(id);
  assert.equal(shouldRecycle(id, limit), true);
  // 0 disables recycling entirely.
  assert.equal(shouldRecycle(id, 0), false);
});
