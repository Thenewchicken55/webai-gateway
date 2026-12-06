import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { listen } from '../src/server/listen.js';

const root = path.resolve(import.meta.dirname, '..');

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(typeof address === 'object' && address ? address.port : 0));
    });
  });

test('the gateway needs no Node HTTP adapter', () => {
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as {
    dependencies: Record<string, string>;
  };
  assert.equal(pkg.dependencies['@hono/node-server'], undefined);
});

test('a reply that takes 11 s still arrives (idleTimeout is off)', async () => {
  const server = listen(
    async () => {
      await new Promise((resolve) => setTimeout(resolve, 11_000));
      return new Response('late but here');
    },
    '127.0.0.1',
    0,
  );
  try {
    const response = await fetch(`${server.url}/`);
    assert.equal(await response.text(), 'late but here');
  } finally {
    server.stop();
  }
});

test('a busy port fails with EADDRINUSE', async () => {
  const port = await freePort();
  const first = listen(() => new Response('one'), '127.0.0.1', port);
  try {
    assert.throws(
      () => listen(() => new Response('two'), '127.0.0.1', port),
      (error: NodeJS.ErrnoException) => error.code === 'EADDRINUSE',
    );
  } finally {
    first.stop();
  }
});

test('`bun src/index.ts serve` listens and answers /health', async () => {
  const port = await freePort();
  const child = spawn(process.execPath, ['src/index.ts', 'serve'], {
    cwd: root,
    env: { ...process.env, PORT: String(port), API_KEY: '', API_KEY_FILE: '', LOG_LEVEL: 'silent' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk;
  });
  child.stderr.on('data', (chunk) => {
    output += chunk;
  });
  try {
    const deadline = Date.now() + 20_000;
    let body: { status?: string } | undefined;
    while (!body && Date.now() < deadline && child.exitCode === null) {
      try {
        body = (await (await fetch(`http://127.0.0.1:${port}/health`)).json()) as { status?: string };
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
    assert.ok(body, `gateway never answered /health:\n${output}`);
    assert.match(output, new RegExp(`listening on http://127\\.0\\.0\\.1:${port}`));
  } finally {
    child.kill('SIGTERM');
  }
});
