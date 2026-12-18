import { lookup } from 'node:dns/promises';

/**
 * OpenAI content parts → text plus attachments the browser can upload.
 *
 * Images arrive as `image_url` data URLs and files as `file` parts with
 * base64 `file_data`, which is what the OpenAI SDK produces for either.
 *
 * Remote `https://` image URLs are fetched server-side only when
 * `ALLOW_REMOTE_IMAGES` is on, and even then the fetch is guarded: public
 * hosts only (no loopback, private or link-local addresses — an install would
 * otherwise be an SSRF proxy into your network), image content types only,
 * the same size cap as uploads, and a hard timeout. With the flag off (the
 * default) remote URLs stay as a text placeholder.
 */

export type Attachment = { name: string; mime: string; data: Buffer };

const DATA_URL_RE = /^data:([^;,]+)?(;base64)?,(.*)$/s;

const EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'text/csv': 'csv',
  'application/json': 'json',
};

const extensionFor = (mime: string, fallbackName?: string): string => {
  const known = EXTENSIONS[mime.split(';')[0].trim().toLowerCase()];
  if (known) return known;
  const fromName = fallbackName?.match(/\.([a-z0-9]{1,5})$/i)?.[1];
  return fromName?.toLowerCase() ?? 'bin';
};

const MAX_REDIRECTS = 5;

export type RemoteImagePolicy = {
  /** Master switch: off means remote URLs are never fetched. */
  enabled: boolean;
  /** When non-empty, only these hosts are fetched. */
  allowHosts: string[];
  maxBytes: number;
  timeoutMs: number;
  /** Injectable for tests. */
  fetchImpl?: typeof fetch;
  /** Injectable DNS resolver for tests. */
  resolve?: (host: string) => Promise<{ address: string }[]>;
};

export type ParseLimits = { maxBytes: number; maxFiles: number; remote: RemoteImagePolicy };

export type ParseResult = { text: string; attachments: Attachment[]; error?: string };

/** Decodes a data URL (or bare base64) into an attachment. */
function decodeDataUrl(
  value: string,
  fallbackMime: string,
  fallbackName: string,
): { attachment?: Attachment; error?: string } {
  const match = DATA_URL_RE.exec(value.trim());
  if (!match) return { error: 'not a data URL' };
  const mime = (match[1] ?? fallbackMime).trim() || fallbackMime;
  if (!match[2]) return { error: 'only base64 data URLs are supported' };
  let data: Buffer;
  try {
    data = Buffer.from(match[3].replace(/\s+/g, ''), 'base64');
  } catch {
    return { error: 'invalid base64' };
  }
  if (!data.length) return { error: 'empty payload' };
  return { attachment: { name: fallbackName || `attachment.${extensionFor(mime)}`, mime, data } };
}

/**
 * Turns one message's parts into the text to paste and the attachments to
 * upload. Attachments get a `[attached: name]` placeholder so a provider
 * without a file input still receives a mention of them.
 */
export async function parseContentParts(parts: unknown[], limits: ParseLimits): Promise<ParseResult> {
  const texts: string[] = [];
  const attachments: Attachment[] = [];
  let total = 0;
  let index = 0;

  const push = (attachment: Attachment) => {
    if (attachments.length >= limits.maxFiles) return { error: `too many attachments (max ${limits.maxFiles})` };
    total += attachment.data.length;
    if (total > limits.maxBytes) return { error: `attachments exceed ${limits.maxBytes} bytes` };
    attachments.push(attachment);
    texts.push(`[attached: ${attachment.name}]`);
    return {};
  };

  for (const raw of parts) {
    const part = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const type = typeof part.type === 'string' ? part.type : 'text';

    if (type === 'text' || type === 'input_text') {
      if (typeof part.text === 'string' && part.text.trim()) texts.push(part.text);
      continue;
    }

    if (type === 'image_url' || type === 'input_image' || type === 'image') {
      index += 1;
      const urlValue = part.image_url ?? part.url;
      const url =
        typeof urlValue === 'string'
          ? urlValue
          : urlValue && typeof urlValue === 'object' && typeof (urlValue as { url?: unknown }).url === 'string'
            ? (urlValue as { url: string }).url
            : '';
      if (!url) {
        texts.push('[image omitted: no url]');
        continue;
      }
      const decoded = decodeDataUrl(url, 'image/png', `image-${index}.png`);
      if (!decoded.attachment) {
        if (!url.startsWith('data:')) {
          const fetched = await fetchRemoteImage(url, limits.remote, index);
          if (fetched.error) {
            texts.push(`[image omitted: ${fetched.error}]`);
            continue;
          }
          const failure = push(fetched.attachment!);
          if (failure.error) return { text: texts.join('\n'), attachments, error: failure.error };
          continue;
        }
        texts.push(`[image omitted: ${decoded.error}]`);
        continue;
      }
      const failure = push(decoded.attachment);
      if (failure.error) return { text: texts.join('\n'), attachments, error: failure.error };
      continue;
    }

    if (type === 'file') {
      index += 1;
      const file = (part.file && typeof part.file === 'object' ? part.file : {}) as Record<string, unknown>;
      const name = typeof file.filename === 'string' && file.filename.trim() ? file.filename.trim() : '';
      const data = typeof file.file_data === 'string' ? file.file_data : '';
      const mime = typeof file.mime_type === 'string' ? file.mime_type : 'application/octet-stream';
      if (!data) {
        texts.push(`[file omitted: ${name || 'no data'}]`);
        continue;
      }
      const decoded = decodeDataUrl(data, mime, name || `file-${index}.${extensionFor(mime)}`);
      if (!decoded.attachment) {
        texts.push(`[file omitted: ${decoded.error}]`);
        continue;
      }
      if (name) decoded.attachment.name = name;
      const failure = push(decoded.attachment);
      if (failure.error) return { text: texts.join('\n'), attachments, error: failure.error };
      continue;
    }

    texts.push(`[${type}]`);
  }

  return { text: texts.join('\n'), attachments };
}

/**
 * Which uploads belong on this turn: a fresh chat replays the transcript's
 * files, a reused conversation page already has them attached, so only the
 * newest user message's files are new there.
 */
export function attachmentsForTurn(
  messages: { role: string; attachments?: Attachment[] }[],
  fresh: boolean,
): Attachment[] {
  if (fresh) return messages.flatMap((message) => message.attachments ?? []);
  const lastUser = [...messages].reverse().find((message) => message.role === 'user');
  return lastUser?.attachments ?? [];
}

/** Best-effort MIME for a filename when the caller only supplied a name. */
export function mimeForName(name: string): string {
  const ext = name.match(/\.([a-z0-9]{1,5})$/i)?.[1]?.toLowerCase();
  switch (ext) {
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'webp':
      return 'image/webp';
    case 'gif':
      return 'image/gif';
    case 'pdf':
      return 'application/pdf';
    case 'txt':
    case 'md':
      return 'text/plain';
    default:
      return 'application/octet-stream';
  }
}

/**
 * Whether an IP address (v4 or v6 literal) points into a network the gateway
 * must never fetch: loopback, private, link-local/metadata, CGNAT, multicast.
 */
export function isBlockedIp(ip: string): boolean {
  const address = ip.toLowerCase().replace(/^%.*$/, '');
  if (address === '::1' || address === '::') return true;
  const v4 = address.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a >= 224
    );
  }
  // IPv6: ::ffff:x.y.z.w carries an IPv4 address inside; fc00::/7 is private,
  // fe80::/10 link-local.
  const mapped = address.match(/^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (mapped) return isBlockedIp(mapped.slice(1).join('.'));
  if (address.startsWith('fc') || address.startsWith('fd') || address.startsWith('fe8')) return true;
  return false;
}

/**
 * A hostname is fetchable only when it is a public https host and every
 * address it resolves to is public. A name that resolves to a private address
 * would otherwise let a request reach an internal service by DNS instead of by
 * URL spelling.
 */
export async function isFetchableHost(
  hostname: string,
  resolve: (host: string) => Promise<{ address: string }[]> = (host) => lookup(host, { all: true }),
): Promise<boolean> {
  if (isBlockedHost(hostname)) return false;
  try {
    const addresses = await resolve(hostname);
    if (!addresses.length) return false;
    return addresses.every((entry) => !isBlockedIp(entry.address));
  } catch {
    return false;
  }
}

/** Hosts that must never be fetched, however they are spelled. */
export function isBlockedHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal'))
    return true;
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local, cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // multicast / reserved
    return false;
  }
  if (host.startsWith('[') && host.endsWith(']')) {
    const v6 = host.slice(1, -1).toLowerCase();
    return v6 === '::1' || v6 === '::' || v6.startsWith('fc') || v6.startsWith('fd') || v6.startsWith('fe8');
  }
  return false;
}

async function fetchRemoteImage(
  url: string,
  policy: RemoteImagePolicy,
  index: number,
): Promise<{ attachment?: Attachment; error?: string }> {
  if (!policy.enabled) return { error: 'remote URLs are not downloaded (set ALLOW_REMOTE_IMAGES=true)' };

  const fetchImpl = policy.fetchImpl ?? fetch;
  /**
   * Every hop is validated: with `redirect: 'follow'` a public URL could hand
   * off to an internal address and skip the checks entirely. The hostname is
   * also resolved and all its addresses checked, so a public-looking name that
   * DNS-resolves into a private network is refused before the request.
   */
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    let parsed: URL;
    try {
      parsed = new URL(current);
    } catch {
      return { error: 'invalid URL' };
    }
    if (parsed.protocol !== 'https:') return { error: `blocked URL ${parsed.protocol}//${parsed.hostname}` };
    if (!(await isFetchableHost(parsed.hostname, policy.resolve))) return { error: `blocked host ${parsed.hostname}` };
    if (policy.allowHosts.length && !policy.allowHosts.includes(parsed.hostname))
      return { error: `host ${parsed.hostname} is not in REMOTE_IMAGE_ALLOWLIST` };

    let response: Response;
    try {
      response = await fetchImpl(current, {
        signal: AbortSignal.timeout(policy.timeoutMs),
        redirect: 'manual',
        headers: { accept: 'image/*' },
      });
    } catch (error) {
      return { error: `fetch failed (${error instanceof Error ? error.name : 'error'})` };
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) return { error: `redirect without a location (HTTP ${response.status})` };
      if (hop === MAX_REDIRECTS) return { error: 'too many redirects' };
      try {
        current = new URL(location, current).toString();
      } catch {
        return { error: 'invalid redirect location' };
      }
      await response.body?.cancel().catch(() => undefined);
      continue;
    }
    if (!response.ok) return { error: `fetch returned HTTP ${response.status}` };
    const type = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (!type.startsWith('image/')) return { error: `not an image (${type || 'unknown type'})` };

    // Read incrementally and abort as soon as the budget is exceeded: a huge
    // body must never be buffered in full before the size check.
    const chunks: Buffer[] = [];
    let received = 0;
    try {
      const reader = response.body?.getReader();
      if (!reader) return { error: 'empty response' };
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.byteLength;
        if (received > policy.maxBytes) {
          await reader.cancel().catch(() => undefined);
          return { error: `image exceeds ${policy.maxBytes} bytes` };
        }
        chunks.push(Buffer.from(value));
      }
    } catch (error) {
      return { error: `fetch failed (${error instanceof Error ? error.name : 'error'})` };
    }
    const buffer = Buffer.concat(chunks);
    if (!buffer.length) return { error: 'empty response' };
    const name = `image-${index}.${extensionFor(type === 'image/jpg' ? 'image/jpeg' : type)}`;
    return { attachment: { name, mime: type, data: buffer } };
  }
  return { error: 'too many redirects' };
}
