import test from 'node:test';
import assert from 'node:assert/strict';
import { providers } from '../src/providers.js';
import { ProviderRunner } from '../src/runner.js';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const user = (content: string) => [{ role: 'user', content }];

test('runs one job at a time per provider', async () => {
  const events: string[] = [];
  const runner = new ProviderRunner(
    providers.copilot,
    async (_provider, messages) => {
      const content = messages[0].content;
      events.push(`start-${content}`);
      await sleep(20);
      events.push(`end-${content}`);
      return content;
    },
    { minDelayMs: 0, maxQueue: 4 },
  );

  const [first, second] = await Promise.all([runner.run(user('a')), runner.run(user('b'))]);
  assert.deepEqual([first, second], ['a', 'b']);
  assert.deepEqual(events, ['start-a', 'end-a', 'start-b', 'end-b']);
});

test('rejects with queue_full when the queue is full', async () => {
  const runner = new ProviderRunner(
    providers.copilot,
    async () => {
      await sleep(30);
      return 'ok';
    },
    { minDelayMs: 0, maxQueue: 1 },
  );

  const first = runner.run(user('a'));
  assert.throws(() => runner.run(user('b')), /queue full/);
  assert.equal(await first, 'ok');
});

test('waits the minimum delay between requests', async () => {
  const starts: number[] = [];
  const runner = new ProviderRunner(
    providers.copilot,
    async () => {
      starts.push(Date.now());
      return 'ok';
    },
    { minDelayMs: 150, maxQueue: 4 },
  );

  await runner.run(user('a'));
  await runner.run(user('b'));
  assert.ok(starts.length === 2);
  assert.ok(starts[1] - starts[0] >= 120, `gap was ${starts[1] - starts[0]}ms`);
});

test('continues after a failed job and records the error', async () => {
  const runner = new ProviderRunner(
    providers.copilot,
    async (_provider, messages) => {
      if (messages[0].content === 'boom') throw new Error('expected');
      return 'ok';
    },
    { minDelayMs: 0, maxQueue: 4 },
  );

  await assert.rejects(runner.run(user('boom')), /expected/);
  assert.match(runner.lastError ?? '', /expected/);
  assert.equal(await runner.run(user('fine')), 'ok');
  assert.equal(runner.lastError, undefined);
});

test('records recent results for /debug/sites', async () => {
  const runner = new ProviderRunner(
    providers.copilot,
    async (_provider, messages) => {
      if (messages[0].content === 'boom') throw new Error('expected');
      return 'ok';
    },
    { minDelayMs: 0, maxQueue: 4 },
  );

  await runner.run(user('a'));
  await assert.rejects(runner.run(user('boom')), /expected/);
  assert.equal(runner.recent.length, 2);
  assert.equal(runner.recent[0].ok, true);
  assert.equal(runner.recent[1].ok, false);
  assert.equal(runner.recent[1].code, 'server_error');
  assert.ok(runner.recent[1].ms >= 0);
});
