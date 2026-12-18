import test from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
declare const Bun: {
  serve(options: { port: number; tls: { key: string; cert: string }; fetch: () => Response }): {
    port: number;
    stop(force?: boolean): void;
  };
};

import {
  attachmentsForTurn,
  isBlockedHost,
  parseContentParts,
  pinnedRequest,
  type Attachment,
} from '../src/attachments.js';

const remote = (overrides: Partial<Parameters<typeof parseContentParts>[1]['remote']> = {}) => ({
  enabled: true,
  allowHosts: [],
  maxBytes: 1_000_000,
  timeoutMs: 5_000,
  // Tests never hit DNS: hosts resolve to a public address unless overridden.
  resolve: async () => [{ address: '93.184.216.34' }],
  ...overrides,
});

test('blocks loopback, private and link-local image hosts', () => {
  for (const host of [
    'localhost',
    'metadata.google.internal',
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.9',
    '172.31.255.1',
    '192.168.1.1',
    '169.254.169.254',
    '100.100.1.1',
    '[::1]',
    '[fd00::1]',
    '[fe80::1]',
    'mybox.local',
    'host.internal',
  ]) {
    assert.equal(isBlockedHost(host), true, host);
  }
  for (const host of ['example.com', '8.8.8.8', 'photos.example.org', '142.250.80.46']) {
    assert.equal(isBlockedHost(host), false, host);
  }
});

test('remote image URLs are left as placeholders when fetching is off', async () => {
  const result = await parseContentParts([{ type: 'image_url', image_url: { url: 'https://example.com/cat.png' } }], {
    maxBytes: 1_000_000,
    maxFiles: 5,
    remote: remote({ enabled: false }),
  });
  assert.equal(result.attachments.length, 0);
  assert.match(result.text, /remote URLs are not downloaded/);
});

test('fetches allowed remote images with the injected fetcher', async () => {
  const calls: string[] = [];
  const fetchImpl = (async (url: string | URL) => {
    calls.push(String(url));
    return new Response(Buffer.from([1, 2, 3, 4]), {
      status: 200,
      headers: { 'content-type': 'image/png' },
    });
  }) as typeof fetch;
  const result = await parseContentParts([{ type: 'image_url', image_url: { url: 'https://example.com/cat.png' } }], {
    maxBytes: 1_000_000,
    maxFiles: 5,
    remote: remote({ fetchImpl }),
  });
  assert.deepEqual(calls, ['https://example.com/cat.png']);
  assert.equal(result.attachments.length, 1);
  assert.equal(result.attachments[0].mime, 'image/png');
  assert.equal(result.attachments[0].data.length, 4);
  assert.match(result.text, /\[attached: image-1\.png\]/);
});

test('never fetches private hosts, non-https or non-image responses', async () => {
  let calls = 0;
  const fetchImpl = (async () => {
    calls += 1;
    return new Response('nope', { status: 200, headers: { 'content-type': 'text/html' } });
  }) as typeof fetch;

  for (const url of [
    'http://example.com/cat.png',
    'https://localhost/cat.png',
    'https://169.254.169.254/latest/meta-data',
    'https://192.168.0.2/cat.png',
    'https://10.0.0.1/cat.png',
  ]) {
    const result = await parseContentParts([{ type: 'image_url', image_url: { url } }], {
      maxBytes: 1_000_000,
      maxFiles: 5,
      remote: remote({ fetchImpl }),
    });
    assert.equal(result.attachments.length, 0, url);
    assert.match(result.text, /image omitted/);
  }
  assert.equal(calls, 0, 'blocked URLs must not reach the fetcher');

  const html = await parseContentParts([{ type: 'image_url', image_url: { url: 'https://example.com/page' } }], {
    maxBytes: 1_000_000,
    maxFiles: 5,
    remote: remote({ fetchImpl }),
  });
  assert.equal(html.attachments.length, 0);
  assert.match(html.text, /not an image/);
});

test('honors the host allowlist, size cap and fetch failure', async () => {
  const big = Buffer.alloc(600, 1);
  const fetchImpl = (async (url: string | URL) =>
    new Response(String(url).endsWith('/big') ? big : Buffer.alloc(4), {
      status: 200,
      headers: { 'content-type': 'image/jpeg' },
    })) as typeof fetch;

  const allowed = await parseContentParts([{ type: 'image_url', image_url: { url: 'https://a.com/x.jpg' } }], {
    maxBytes: 1_000_000,
    maxFiles: 5,
    remote: remote({ fetchImpl, allowHosts: ['a.com'] }),
  });
  assert.equal(allowed.attachments.length, 1);

  const denied = await parseContentParts([{ type: 'image_url', image_url: { url: 'https://b.com/x.jpg' } }], {
    maxBytes: 1_000_000,
    maxFiles: 5,
    remote: remote({ fetchImpl, allowHosts: ['a.com'] }),
  });
  assert.match(denied.text, /not in REMOTE_IMAGE_ALLOWLIST/);

  const oversized = await parseContentParts([{ type: 'image_url', image_url: { url: 'https://a.com/big' } }], {
    maxBytes: 1_000_000,
    maxFiles: 5,
    remote: remote({ fetchImpl, allowHosts: ['a.com'], maxBytes: 100 }),
  });
  assert.match(oversized.text, /exceeds 100 bytes/);

  const failing = await parseContentParts([{ type: 'image_url', image_url: { url: 'https://a.com/x.jpg' } }], {
    maxBytes: 1_000_000,
    maxFiles: 5,
    remote: remote({
      fetchImpl: (async () => {
        throw new Error('offline');
      }) as typeof fetch,
    }),
  });
  assert.match(failing.text, /fetch failed/);
});

test('the pinned path validates DNS before any connection is attempted', async () => {
  // No fetchImpl injected: the pinned node path is used, and the guard must
  // refuse a rebinding hostname before a socket is opened.
  const result = await parseContentParts(
    [{ type: 'image_url', image_url: { url: 'https://rebind.example.com/cat.png' } }],
    {
      maxBytes: 1_000_000,
      maxFiles: 5,
      remote: remote({
        fetchImpl: undefined,
        resolve: async () => [{ address: '127.0.0.1' }],
      }),
    },
  );
  assert.equal(result.attachments.length, 0);
  assert.match(result.text, /blocked host/);
});

test('a public-looking hostname that resolves into a private network is refused', async () => {
  let calls = 0;
  const fetchImpl = (async () => {
    calls += 1;
    return new Response(Buffer.alloc(4), { status: 200, headers: { 'content-type': 'image/png' } });
  }) as typeof fetch;
  const result = await parseContentParts(
    [{ type: 'image_url', image_url: { url: 'https://evil.example.com/cat.png' } }],
    {
      maxBytes: 1_000_000,
      maxFiles: 5,
      remote: remote({
        fetchImpl,
        resolve: async () => [{ address: '10.0.0.5' }],
      }),
    },
  );
  assert.equal(result.attachments.length, 0);
  assert.equal(calls, 0);
  assert.match(result.text, /blocked host/);
});

test('a redirect to a private host is refused before the request', async () => {
  const hops: string[] = [];
  const fetchImpl = (async (url: string | URL) => {
    hops.push(String(url));
    if (String(url).endsWith('/start')) {
      return new Response(null, { status: 302, headers: { location: 'https://internal.local/secret.png' } });
    }
    return new Response(Buffer.alloc(4), { status: 200, headers: { 'content-type': 'image/png' } });
  }) as typeof fetch;
  const result = await parseContentParts([{ type: 'image_url', image_url: { url: 'https://a.com/start' } }], {
    maxBytes: 1_000_000,
    maxFiles: 5,
    remote: remote({ fetchImpl }),
  });
  assert.equal(result.attachments.length, 0);
  assert.deepEqual(hops, ['https://a.com/start']);
  assert.match(result.text, /blocked host/);
});

const file = (name: string): Attachment => ({ name, mime: 'application/octet-stream', data: Buffer.alloc(1) });

test('fresh chats replay every attachment, reused pages only the newest turn', () => {
  const messages = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'one', attachments: [file('a.png')] },
    { role: 'assistant', content: 'ok' },
    { role: 'user', content: 'two', attachments: [file('b.pdf')] },
    { role: 'user', content: 'three' },
  ];
  assert.deepEqual(
    attachmentsForTurn(messages, true).map((attachment) => attachment.name),
    ['a.png', 'b.pdf'],
  );
  // The last user message carries no attachments: a text-only follow-up
  // re-uploads nothing.
  assert.deepEqual(attachmentsForTurn(messages, false), []);
  const withFiles = [...messages.slice(0, 4), { role: 'user', content: 'three', attachments: [file('c.txt')] }];
  assert.deepEqual(
    attachmentsForTurn(withFiles, false).map((attachment) => attachment.name),
    ['c.txt'],
  );
});

test('pinnedRequest connects to the validated address without consulting DNS', { timeout: 20_000 }, async () => {
  // The hostname is deliberately unresolvable (.test): if the lookup override
  // is ignored, DNS fails and the request never returns a body.
  const dir = mkdtempSync(path.join(tmpdir(), 'webai-pin-'));
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  try {
    execSync(`openssl req -x509 -newkey rsa:2048 -nodes -keyout ${key} -out ${cert} -subj "/CN=pin-host.test" -days 2`);
  } catch {
    rmSync(dir, { recursive: true, force: true });
    return; // no openssl available; the CI images have it
  }
  const server = Bun.serve({
    port: 0,
    tls: { key: readFileSync(key, 'utf8'), cert: readFileSync(cert, 'utf8') },
    fetch: () => new Response('PONG'),
  });
  try {
    const response = await pinnedRequest(
      new URL(`https://pin-host.test:${server.port}/`),
      '127.0.0.1',
      AbortSignal.timeout(10_000),
      true,
    );
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'PONG');
  } finally {
    server.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }
});
