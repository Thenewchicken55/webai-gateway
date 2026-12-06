/**
 * Error types ported from webai-gateway. Each one carries the HTTP status and
 * OpenAI-style `type`/`code` a client can switch on, so a login wall, a bot
 * challenge, a rate limit and a stale selector no longer look alike.
 */
export class GatewayError extends Error {
  readonly status: number;
  readonly code: string;
  readonly type: string;
  readonly site?: string;

  constructor(message: string, options: { status: number; code: string; type: string; site?: string }) {
    super(message);
    this.name = new.target.name;
    this.status = options.status;
    this.code = options.code;
    this.type = options.type;
    this.site = options.site;
  }
}

export class BadRequest extends GatewayError {
  constructor(message: string, site?: string) {
    super(message, { status: 400, code: 'invalid_request', type: 'invalid_request_error', site });
  }
}

export class UnsupportedFeature extends GatewayError {
  constructor(message: string, site?: string) {
    super(message, { status: 400, code: 'unsupported_feature', type: 'invalid_request_error', site });
  }
}

export class NeedsLogin extends GatewayError {
  constructor(message: string, site?: string) {
    super(message, { status: 503, code: 'needs_login', type: 'webai_needs_login', site });
  }
}

/** Captcha / Cloudflare / block page. The request stops; nothing tries to get past it. */
export class NeedsHuman extends GatewayError {
  constructor(message: string, site?: string) {
    super(message, { status: 503, code: 'needs_human', type: 'webai_needs_human', site });
  }
}

export class RateLimited extends GatewayError {
  constructor(message: string, site?: string, code = 'rate_limited') {
    super(message, { status: 429, code, type: 'rate_limit_error', site });
  }
}

export class QueueFull extends RateLimited {
  constructor(message: string, site?: string) {
    super(message, site, 'queue_full');
  }
}

export class ResponseTimeout extends GatewayError {
  constructor(message: string, site?: string) {
    super(message, { status: 504, code: 'response_timeout', type: 'timeout_error', site });
  }
}

/** Selectors drifted or the page reached an unexpected state; debug artifacts are saved. */
export class AdapterError extends GatewayError {
  constructor(message: string, site?: string) {
    super(message, { status: 502, code: 'adapter_error', type: 'webai_adapter_error', site });
  }
}

/** Streaming only: the page changed text that had already been sent as SSE deltas. */
export class StreamRewritten extends GatewayError {
  constructor(message: string, site?: string) {
    super(message, { status: 502, code: 'stream_rewritten', type: 'webai_adapter_error', site });
  }
}

export class Cancelled extends GatewayError {
  constructor(message: string, site?: string) {
    super(message, { status: 499, code: 'cancelled', type: 'cancelled', site });
  }
}

export class SiteDisabled extends GatewayError {
  constructor(message: string, site?: string) {
    super(message, { status: 503, code: 'site_disabled', type: 'invalid_request_error', site });
  }
}

export const abortError = () => new Cancelled('The request was cancelled');
