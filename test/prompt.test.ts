import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateTokens, flattenMessages } from '../src/prompt.js';

test('passes a short conversation through with role labels', () => {
  const flattened = flattenMessages([{ role: 'user', content: 'hello' }]);
  assert.equal(flattened, 'USER:\nhello');
});

test('keeps the system prompt when trimming a long conversation', () => {
  const system = 'SYSTEM-INSTRUCTIONS '.repeat(50);
  const history = Array.from({ length: 20 }, (_, index) => ({
    role: 'user',
    content: `turn ${index} ${'x'.repeat(300)}`,
  }));
  const flattened = flattenMessages([{ role: 'system', content: system }, ...history], 1_200);
  assert.ok(flattened.includes('SYSTEM-INSTRUCTIONS'));
  assert.ok(flattened.includes('earlier context truncated'));
  assert.ok(flattened.length < 1_400, `unexpected length ${flattened.length}`);
  assert.ok(flattened.includes('turn 19'), 'newest turn should survive trimming');
  assert.ok(!flattened.includes('turn 0 '), 'oldest turn should be dropped');
});

test('estimates usage from characters', () => {
  assert.equal(estimateTokens(''), 0);
  assert.equal(estimateTokens('12345'), 2);
});
