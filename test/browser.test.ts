import test from 'node:test';
import assert from 'node:assert/strict';
import { noteRequest, profileDirName, sanitizeProfile, shouldRecycle } from '../src/browser/browser.js';

test('counts requests per provider and recycles at the limit', () => {
  const id = 'devin';
  const limit = noteRequest(id) + 1;
  assert.equal(shouldRecycle(id, 'default', limit), false);
  noteRequest(id);
  assert.equal(shouldRecycle(id, 'default', limit), true);
  // 0 disables recycling entirely.
  assert.equal(shouldRecycle(id, 'default', 0), false);
});

test('counts requests per profile, not per provider only', () => {
  const limit = noteRequest('grok', 'work') + 1;
  assert.equal(shouldRecycle('grok', 'work', limit), false);
  noteRequest('grok', 'work');
  assert.equal(shouldRecycle('grok', 'work', limit), true);
  assert.equal(shouldRecycle('grok', 'default', limit), false);
});

test('sanitizes profile names and keeps their directories apart', () => {
  assert.equal(sanitizeProfile(' Work Account '), 'workaccount');
  assert.equal(sanitizeProfile('../../etc/passwd'), 'etcpasswd');
  assert.equal(sanitizeProfile(''), 'default');
  assert.equal(sanitizeProfile(undefined), 'default');
  assert.equal(profileDirName('copilot'), 'copilot');
  assert.equal(profileDirName('copilot', 'work'), 'copilot@work');
  assert.notEqual(profileDirName('copilot', 'work'), profileDirName('copilot', 'home'));
});
