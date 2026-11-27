import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  artifactLines,
  artifactPaths,
  envLine,
  pageStateLines,
  redact,
  renderDiagnostic,
} from '../scripts/diagnostic.js';

test('redact masks the API key, bearer and cookie values, tokens and URL queries', () => {
  const key = 'wgk_live_0123456789abcdef';
  const text = [
    `using ${key}`,
    'authorization: Bearer abc.def.ghi',
    'cookie=MUID=12345; other=1',
    'token: "short1"',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig',
    'sk-proj-abcdefgh12345678',
    `${'x'.repeat(10)}A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7`,
    'https://copilot.microsoft.com/chats/abc?token=zzz&x=1#frag',
  ].join('\n');
  const out = redact(text, [key]);
  for (const leaked of [key, 'abc.def.ghi', 'MUID=12345', 'short1', 'eyJhbGci', 'sk-proj', 'token=zzz', 'frag']) {
    assert.ok(!out.includes(leaked), `leaked ${leaked}:\n${out}`);
  }
  assert.match(out, /https:\/\/copilot\.microsoft\.com\/chats\/abc\?\[query removed\]/);
  assert.equal(redact(out), out, 'redacting twice changes nothing');
});

test('env line reports whether secrets are set, never their values', () => {
  const line = envLine({ API_KEY: 'super-secret-value', API_KEY_FILE: '/x/key', PORT: '8787' });
  assert.match(line, /API_KEY=set/);
  assert.match(line, /API_KEY_FILE=set/);
  assert.match(line, /PORT=8787/);
  assert.ok(!line.includes('super-secret-value'));
  assert.ok(!line.includes('/x/key'));
  assert.equal(redact(line), line);
});

test('page state lists selector hits and hints at groups with nothing visible', () => {
  const lines = pageStateLines({
    input: [{ selector: 'textarea', count: 0, visible: 0 }],
    response: [{ selector: '.msg', count: 2, visible: 2 }],
    _page: { url: 'https://copilot.microsoft.com/', title: 'Copilot' },
  });
  assert.match(lines.join('\n'), /none input\s+textarea 0\/0/);
  assert.match(lines.join('\n'), /ok {3}response\s+\.msg 2\/2/);
  assert.match(lines.join('\n'), /hint {5}input: no composer visible/);
});

test('artifact paths come from error text and are summarized without reading page content', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'webai-artifacts-'));
  try {
    writeFileSync(path.join(dir, 'dom.html'), '<p>private conversation text</p>');
    writeFileSync(
      path.join(dir, 'meta.json'),
      JSON.stringify({ reason: 'adapter_error', url: 'https://example.test/c/1?session=abc', title: 'Chat' }),
    );
    const dirs = artifactPaths([`Copilot: no reply [debug artifacts: ${dir}]`], [null, dir]);
    assert.deepEqual(dirs, [dir]);
    const out = artifactLines(dirs).join('\n');
    assert.match(out, /dom\.html/);
    assert.match(out, /reason="adapter_error"/);
    assert.ok(!out.includes('private conversation text'));
    assert.ok(!out.includes('session=abc'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the rendered diagnostic carries versions, the failure and the log, with the key masked', () => {
  const key = 'wgk_test_secret_value_123';
  const out = renderDiagnostic({
    root: path.resolve(import.meta.dirname, '..'),
    provider: 'copilot',
    base: 'http://127.0.0.1:8787',
    startedGateway: true,
    failures: [{ step: 'start gateway', detail: 'gateway exited with code 1', fix: 'bun install' }],
    gatewayLog: `error: Cannot find module 'hono/ws'\nkey was ${key}`,
    artifacts: [],
    secrets: [key],
  });
  assert.match(out, /bun {6}\d+\.\d+/);
  assert.match(out, /deps {5}hono \d/);
  assert.match(out, /start gateway: gateway exited with code 1/);
  assert.match(out, /Cannot find module 'hono\/ws'/);
  assert.ok(!out.includes(key));
});

test('browser launch failures name the usual fix', async () => {
  const { launchHint } = await import('../src/browser/browser.js');
  assert.match(launchHint('Failed to create a ProcessSingleton for your profile directory'), /close it and retry/);
  assert.match(launchHint('Missing X server or $DISPLAY'), /HEADLESS=true/);
  assert.match(launchHint("Executable doesn't exist at /x/chrome"), /install-browser/);
});
