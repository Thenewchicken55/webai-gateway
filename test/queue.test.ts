import test from 'node:test';
import assert from 'node:assert/strict';
import { SerialQueue } from '../src/queue.js';

test('runs jobs serially in submission order', async () => {
  const queue = new SerialQueue();
  const events: string[] = [];
  const first = queue.run(async () => {
    events.push('start-1');
    await new Promise((r) => setTimeout(r, 10));
    events.push('end-1');
    return 1;
  });
  const second = queue.run(async () => {
    events.push('start-2');
    events.push('end-2');
    return 2;
  });
  assert.deepEqual(await Promise.all([first, second]), [1, 2]);
  assert.deepEqual(events, ['start-1', 'end-1', 'start-2', 'end-2']);
});

test('continues after a failed job', async () => {
  const queue = new SerialQueue();
  await assert.rejects(
    queue.run(async () => {
      throw new Error('expected');
    }),
  );
  assert.equal(await queue.run(async () => 'ok'), 'ok');
});
