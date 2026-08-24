import test from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.js';

test('uses safe localhost defaults', () => {
  assert.equal(config.host, '127.0.0.1');
  assert.ok(config.port > 0);
  assert.ok(config.maxBodyBytes > 0);
  assert.ok(config.maxMessages > 0);
});
