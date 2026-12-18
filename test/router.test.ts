import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRouterSettings, DEFAULT_ROUTER } from '../src/config.js';
import { QueueFull, RateLimited, NeedsLogin, BadRequest } from '../src/errors.js';
import { providers } from '../src/providers.js';
import {
  canFailover,
  clearRoutingState,
  isAutoModel,
  noteFailure,
  noteSuccess,
  planAttempts,
  rememberSite,
  stickySite,
} from '../src/router.js';

const claude = providers.claude;
const gemini = providers.gemini;
const qwen = providers.qwen;
const enabled = [claude, gemini, qwen];

test('recognizes the auto model ids', () => {
  for (const id of ['auto', 'free', 'any', 'router', ' webai/Auto ']) assert.equal(isAutoModel(id), true, id);
  for (const id of ['claude', 'gpt', 'automatic']) assert.equal(isAutoModel(id), false, id);
});

test('auto walks the configured order, then the remaining providers', () => {
  const plan = planAttempts({ requested: null, enabled, order: ['qwen', 'claude'], fallback: true, maxAttempts: 5 });
  assert.equal(plan.auto, true);
  assert.deepEqual(
    plan.providers.map((provider) => provider.id),
    ['qwen', 'claude', 'gemini'],
  );
});

test('auto puts the conversation sticky site first', () => {
  const plan = planAttempts({
    requested: null,
    enabled,
    fallback: true,
    maxAttempts: 3,
    stickyId: 'qwen',
  });
  assert.equal(plan.providers[0].id, 'qwen');
  assert.equal(plan.providers.length, 3);
});

test('auto skips cooling sites, including the first, until none are left', () => {
  const now = Date.now();
  const plan = planAttempts({
    requested: null,
    enabled,
    fallback: true,
    maxAttempts: 5,
    now,
    cooldownOf: (id) => (id === 'gemini' ? now + 60_000 : undefined),
  });
  assert.deepEqual(
    plan.providers.map((provider) => provider.id),
    ['claude', 'qwen'],
  );
  assert.deepEqual(plan.skipped, ['gemini']);

  // With auto, a cooling first choice is skipped too: one attempt budget
  // should reach a healthy site instead of failing on the resting one.
  const firstCooling = planAttempts({
    requested: null,
    enabled,
    fallback: true,
    maxAttempts: 1,
    now,
    cooldownOf: (id) => (id === 'claude' ? now + 60_000 : undefined),
  });
  assert.deepEqual(
    firstCooling.providers.map((provider) => provider.id),
    ['gemini'],
  );
  assert.deepEqual(firstCooling.skipped, ['claude']);

  const allCooling = planAttempts({
    requested: null,
    enabled,
    fallback: true,
    maxAttempts: 5,
    now,
    cooldownOf: () => now + 60_000,
  });
  assert.equal(allCooling.providers.length, 3);
});

test('an explicitly requested provider is always tried first, even when cooling', () => {
  const now = Date.now();
  const plan = planAttempts({
    requested: claude,
    enabled,
    fallback: true,
    maxAttempts: 3,
    now,
    cooldownOf: (id) => (id === 'claude' ? now + 60_000 : undefined),
  });
  assert.equal(plan.providers[0].id, 'claude');
  assert.ok(!plan.skipped.includes('claude'));
});

test("a named model is never reordered by another conversation's sticky site", () => {
  const plan = planAttempts({
    requested: claude,
    enabled,
    fallback: true,
    maxAttempts: 3,
    stickyId: 'qwen',
  });
  assert.equal(plan.providers[0].id, 'claude');
});

test('a named model only falls over when fallback is enabled', () => {
  const pinned = planAttempts({ requested: claude, enabled, fallback: false, maxAttempts: 5 });
  assert.deepEqual(
    pinned.providers.map((provider) => provider.id),
    ['claude'],
  );
  const falling = planAttempts({ requested: claude, enabled, fallback: true, maxAttempts: 2 });
  assert.deepEqual(
    falling.providers.map((provider) => provider.id),
    ['claude', 'gemini'],
  );
});

test('only retryable typed failures fail over', () => {
  assert.equal(canFailover(new RateLimited('limited', 'claude')), true);
  assert.equal(canFailover(new NeedsLogin('signed out', 'claude')), true);
  assert.equal(canFailover(new BadRequest('bad body')), false);
  assert.equal(canFailover(new Error('boom')), false);
});

test('a limit cools the site down until it succeeds again', () => {
  clearRoutingState();
  const now = Date.now();
  const until = noteFailure('gemini', new RateLimited('limited', 'gemini'), now);
  assert.ok(until && until > now);
  // A configured cap shortens the table entry but never lengthens it.
  const capped = noteFailure('qwen', new RateLimited('limited', 'qwen'), now, 60_000);
  assert.ok(capped && capped - now <= 60_000);
  const cappedShort = noteFailure('zai', new QueueFull('full', 'zai'), now, 60_000);
  assert.ok(cappedShort && cappedShort - now <= 5_000);
  assert.equal(stickySite('nope', 60_000), undefined);
  noteSuccess('gemini');
  assert.equal(noteFailure('gemini', new BadRequest('bad')), undefined);
});

test('remembers which provider served a conversation', () => {
  clearRoutingState();
  rememberSite('default::abc', 'qwen');
  assert.equal(stickySite('default::abc', 60_000), 'qwen');
  assert.equal(stickySite('default::abc', -1), undefined);
});

test('router settings default to failover with a sticky conversation', () => {
  assert.deepEqual(buildRouterSettings(undefined), DEFAULT_ROUTER);
  assert.equal(DEFAULT_ROUTER.fallback, true);
  const custom = buildRouterSettings({ order: ['QWEN', ' gemini '], maxAttempts: 50, fallback: false });
  assert.deepEqual(custom.order, ['qwen', 'gemini']);
  assert.equal(custom.maxAttempts, 10);
  assert.equal(custom.fallback, false);
});
