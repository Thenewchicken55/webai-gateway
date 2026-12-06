import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildProviderSettings, config, providerConfig, resolveAuth } from '../src/config.js';
import { providers } from '../src/providers.js';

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

const tempDir = () => mkdtempSync(path.join(tmpdir(), 'webai-config-'));

test('auth stays off when neither API_KEY nor API_KEY_FILE is set', () => {
  assert.deepEqual(resolveAuth({}), { mode: 'disabled' });
  assert.deepEqual(resolveAuth({ API_KEY: '   ' }), { mode: 'disabled' });
});

test('API_KEY and a readable API_KEY_FILE require that key', () => {
  const dir = tempDir();
  const file = path.join(dir, 'api_key');
  writeFileSync(file, 'webai-secret\n');
  assert.deepEqual(resolveAuth({ API_KEY_FILE: file }), { mode: 'required', key: 'webai-secret' });
  assert.deepEqual(resolveAuth({ API_KEY: ' direct ', API_KEY_FILE: file }), { mode: 'required', key: 'direct' });
  rmSync(dir, { recursive: true, force: true });
});

test('an explicit API_KEY_FILE that is missing or empty fails closed', () => {
  const dir = tempDir();
  const missing = resolveAuth({ API_KEY_FILE: path.join(dir, 'nope') });
  assert.equal(missing.mode, 'misconfigured');
  assert.match(missing.mode === 'misconfigured' ? missing.reason : '', /ENOENT.*keygen/);
  const empty = path.join(dir, 'empty');
  writeFileSync(empty, '  \n');
  const blank = resolveAuth({ API_KEY_FILE: empty });
  assert.equal(blank.mode, 'misconfigured');
  assert.match(blank.mode === 'misconfigured' ? blank.reason : '', /is empty/);
  rmSync(dir, { recursive: true, force: true });
});

test('serve refuses to start when API_KEY_FILE is set but missing', () => {
  const dir = tempDir();
  const result = spawnSync(process.execPath, ['src/index.ts', 'serve'], {
    env: { ...process.env, API_KEY: '', API_KEY_FILE: path.join(dir, 'missing'), PORT: '0', LOG_LEVEL: 'silent' },
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /Refusing to start: API_KEY_FILE=.*could not be read/);
  assert.doesNotMatch(result.stdout, /listening/);
  rmSync(dir, { recursive: true, force: true });
});

test('passes sites.<id>.model through to the runtime settings', () => {
  assert.equal(buildProviderSettings(providers.copilot, { model: ' Deep ' }).model, 'Deep');
  assert.equal(buildProviderSettings(providers.copilot, {}).model, undefined);
  assert.equal(buildProviderSettings(providers.copilot, { model: '' }).model, undefined);
});

test('loads sites.<id>.model from CONFIG_FILE', () => {
  const dir = tempDir();
  const file = path.join(dir, 'gateway.config.json');
  writeFileSync(file, JSON.stringify({ sites: { copilot: { model: 'Deep' } } }));
  const result = spawnSync(
    process.execPath,
    ['-e', "const { providerConfig } = await import('./src/config.ts'); console.log(providerConfig('copilot').model);"],
    { env: { ...process.env, CONFIG_FILE: file }, encoding: 'utf8', timeout: 30_000 },
  );
  assert.equal(result.stdout.trim(), 'Deep', result.stderr);
  rmSync(dir, { recursive: true, force: true });
});
