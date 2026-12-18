import { GatewayError } from './errors.js';
import { logEvent } from './log.js';
import type { ProviderConfig } from './providers.js';

/**
 * Routing across providers.
 *
 * `auto` (aliases `free`, `any`, `router`) spreads requests over every enabled
 * provider instead of pinning one. When a provider answers with a typed failure
 * another site can plausibly fix -- a usage limit, a full queue, a login wall, a
 * challenge or drifted selectors -- the same conversation is retried on the next
 * provider. Replies are read from one page only, so two answers are never spliced.
 *
 * Context handoff works because a fresh chat gets the whole flattened history:
 * the next provider starts a new chat already holding the conversation.
 */

export const AUTO_MODEL_IDS = ['auto', 'free', 'any', 'router'];

export function isAutoModel(model: string): boolean {
  return AUTO_MODEL_IDS.includes(
    model
      .trim()
      .toLowerCase()
      .replace(/^webai\//, ''),
  );
}

/**
 * Codes another provider can fix. `stream_rewritten` is excluded on purpose:
 * the client already saw deltas, so switching sites would splice two answers.
 */
const FAILOVER_CODES = new Set([
  'rate_limited',
  'queue_full',
  'needs_login',
  'needs_human',
  'site_disabled',
  'adapter_error',
  'response_timeout',
]);

export function canFailover(error: unknown): boolean {
  return error instanceof GatewayError && FAILOVER_CODES.has(error.code);
}

/** A site that failed this way is skipped until its cooldown ends. */
const COOLDOWN_MS: Record<string, number> = {
  rate_limited: 15 * 60_000,
  needs_login: 10 * 60_000,
  needs_human: 10 * 60_000,
  adapter_error: 5 * 60_000,
  queue_full: 5_000,
  response_timeout: 60_000,
  site_disabled: 60_000,
};

const cooldowns = new Map<string, number>();

export const coolingUntil = (id: string): number | undefined => cooldowns.get(id);

/**
 * Puts a site in cooldown. `capMs` (the configured `router.cooldownMs`)
 * shortens a table entry but never lengthens it, so per-error policies that
 * are deliberately short (queue_full, timeouts) stay as they are.
 */
export function noteFailure(id: string, error: unknown, now = Date.now(), capMs?: number): number | undefined {
  if (!(error instanceof GatewayError)) return undefined;
  const tabled = COOLDOWN_MS[error.code];
  if (!tabled) return undefined;
  const cooldown = capMs !== undefined && capMs >= 0 ? Math.min(tabled, capMs) : tabled;
  const until = now + cooldown;
  cooldowns.set(id, until);
  return until;
}

export function noteSuccess(id: string): void {
  cooldowns.delete(id);
}

/**
 * Which provider served the last turn of a conversation. A conversation that
 * moved to another site because of a limit keeps replying from that site
 * instead of bouncing back every turn.
 */
const sticky = new Map<string, { id: string; at: number }>();
const MAX_STICKY = 256;

export function rememberSite(conversationKey: string, id: string, now = Date.now()): void {
  sticky.delete(conversationKey);
  sticky.set(conversationKey, { id, at: now });
  while (sticky.size > MAX_STICKY) {
    const oldest = sticky.keys().next().value;
    if (oldest === undefined) break;
    sticky.delete(oldest);
  }
}

export function forgetSite(conversationKey: string): void {
  sticky.delete(conversationKey);
}

export function stickySite(conversationKey: string, ttlMs: number, now = Date.now()): string | undefined {
  const entry = sticky.get(conversationKey);
  if (!entry) return undefined;
  if (now - entry.at > ttlMs) {
    sticky.delete(conversationKey);
    return undefined;
  }
  return entry.id;
}

/** Test hook; the server never calls this. */
export function clearRoutingState(): void {
  cooldowns.clear();
  sticky.clear();
}

export type AttemptPlan = {
  /** Providers to try, in order; the first one is the preferred site. */
  providers: ProviderConfig[];
  /** True when the request asked for `auto` rather than a named provider. */
  auto: boolean;
  /** Sites skipped because their cooldown has not ended. */
  skipped: string[];
};

/**
 * Ordered attempts for one request.
 *
 * `auto` walks the configured order (then the rest of the enabled providers),
 * puts the conversation's sticky site first, and skips sites in cooldown. If
 * every site is cooling down it still tries them: a limit can clear early, and
 * a request that refuses to run at all is useless.
 */
export function planAttempts(input: {
  requested: ProviderConfig | null;
  enabled: ProviderConfig[];
  order?: string[];
  fallback: boolean;
  maxAttempts: number;
  stickyId?: string;
  now?: number;
  cooldownOf?: (id: string) => number | undefined;
}): AttemptPlan {
  const now = input.now ?? Date.now();
  const coolingUntilOf = input.cooldownOf ?? coolingUntil;
  const cooling = (id: string) => {
    const until = coolingUntilOf(id);
    return until !== undefined && until > now;
  };

  const preferred = (input.order ?? [])
    .map((id) => input.enabled.find((provider) => provider.id === id))
    .filter((provider): provider is ProviderConfig => provider !== undefined);

  const base = input.requested
    ? input.fallback
      ? [input.requested, ...input.enabled.filter((provider) => provider.id !== input.requested?.id)]
      : [input.requested]
    : [...preferred, ...input.enabled.filter((provider) => !preferred.includes(provider))];

  // Stickiness only reorders an `auto` request: a named model always starts
  // with the site the client asked for.
  const ordered =
    input.stickyId && !input.requested
      ? [
          ...base.filter((provider) => provider.id === input.stickyId),
          ...base.filter((provider) => provider.id !== input.stickyId),
        ]
      : base;

  const skipped: string[] = [];
  const ready = ordered.filter((provider) => {
    // Only a site the client explicitly asked for is exempt from its cooldown;
    // `auto` skips a cooling first choice just like any other.
    if (input.requested?.id === provider.id || !cooling(provider.id)) return true;
    skipped.push(provider.id);
    return false;
  });
  // Everything resting is still better than refusing to run: try the full
  // order when no eligible site remains.
  const candidates = ready.length ? ready : ordered;
  return {
    providers: candidates.slice(0, Math.max(1, input.maxAttempts)),
    auto: input.requested === null,
    skipped,
  };
}

/** One log line per failover hop; never includes prompt or reply text. */
export function logFailover(from: string, to: string, error: unknown, attempt: number): void {
  logEvent({
    event: 'failover',
    from,
    to,
    attempt,
    code: error instanceof GatewayError ? error.code : 'server_error',
  });
}
