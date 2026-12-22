/**
 * In-process counters for `/metrics`.
 *
 * Completions record one point each: which site answered, the outcome, the
 * failure code and how long the provider work took (queue wait excluded, the
 * same number the log line reports). Nothing here holds message content.
 * Memory stays bounded: per-site latency samples are capped.
 */

export type CompletionPoint = {
  site: string;
  ok: boolean;
  code?: string;
  /** Provider time (queue wait excluded); null when the request never started. */
  ms?: number | null;
  queuedMs?: number | null;
};

type SiteStats = {
  ok: number;
  error: number;
  codes: Map<string, number>;
  ms: number[];
};

const MAX_SAMPLES = 200;

const sites = new Map<string, SiteStats>();
let startedAt = Date.now();
let total = 0;
let ok = 0;

const siteStats = (site: string): SiteStats => {
  let stats = sites.get(site);
  if (!stats) {
    stats = { ok: 0, error: 0, codes: new Map(), ms: [] };
    sites.set(site, stats);
  }
  return stats;
};

const percentile = (samples: number[], fraction: number): number | null => {
  if (!samples.length) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.floor(fraction * sorted.length));
  return Math.round(sorted[index]);
};

export function recordCompletion(point: CompletionPoint): void {
  total += 1;
  const stats = siteStats(point.site);
  if (point.ok) {
    ok += 1;
    stats.ok += 1;
  } else {
    stats.error += 1;
    const code = point.code ?? 'server_error';
    stats.codes.set(code, (stats.codes.get(code) ?? 0) + 1);
  }
  if (typeof point.ms === 'number' && point.ms >= 0) {
    stats.ms.push(Math.round(point.ms));
    if (stats.ms.length > MAX_SAMPLES) stats.ms.shift();
  }
}

export type MetricsSnapshot = {
  uptime_s: number;
  requests: number;
  ok: number;
  errors: number;
  sites: Record<
    string,
    {
      ok: number;
      errors: number;
      codes: Record<string, number>;
      ms: { p50: number | null; p95: number | null; last: number | null };
    }
  >;
};

export function metricsSnapshot(now = Date.now()): MetricsSnapshot {
  let errors = 0;
  const out: MetricsSnapshot['sites'] = {};
  for (const [site, stats] of sites) {
    errors += stats.error;
    const codes: Record<string, number> = {};
    for (const [code, count] of stats.codes) codes[code] = count;
    out[site] = {
      ok: stats.ok,
      errors: stats.error,
      codes,
      ms: {
        p50: percentile(stats.ms, 0.5),
        p95: percentile(stats.ms, 0.95),
        last: stats.ms.length ? stats.ms[stats.ms.length - 1] : null,
      },
    };
  }
  return { uptime_s: Math.round((now - startedAt) / 1000), requests: total, ok, errors, sites: out };
}

/** Test hook; the server never calls this. */
export function resetMetrics(): void {
  sites.clear();
  startedAt = Date.now();
  total = 0;
  ok = 0;
}
