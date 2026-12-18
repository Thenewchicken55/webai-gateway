import test from 'node:test';
import assert from 'node:assert/strict';
import { isBlockedHost, parseContentParts } from '../src/attachments.js';

const remote = (overrides: Partial<Parameters<typeof parseContentParts>[1]['remote']> = {}) => ({
  enabled: true,
  allowHosts: [],
  maxBytes: 1_000_000,
  timeoutMs: 5_000,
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
