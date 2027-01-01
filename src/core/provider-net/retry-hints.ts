/**
 * Server retry hints (L04 §5.10; header names `m2-verify` item 5, see `docs/testing/verify-log.md`):
 * `retry-after-ms` (OpenAI), `retry-after` in seconds or as an HTTP date (RFC 9110),
 * `anthropic-ratelimit-{requests,tokens,input-tokens,output-tokens}-reset` (RFC 3339 instants) and
 * `x-ratelimit-reset-{requests,tokens}` (OpenAI durations such as `1s`, `6m0s`, `20ms`).
 * `retry-after(-ms)` is the server's answer about this failure and wins on any status. The reset
 * headers describe rate-limit windows and come on every response, so they count only for a rate
 * limit (429, 529), and only the window that is exhausted (`…-remaining` = 0); when no window says
 * so, the soonest reset (never the longest of unrelated windows). A malformed value is ignored.
 * Bounded to 1 day.
 */

const DAY_MS = 86_400_000;

function bounded(ms: number): number | undefined {
  return Number.isFinite(ms) && ms >= 0 ? Math.min(Math.ceil(ms), DAY_MS) : undefined;
}

/** OpenAI durations: `1h2m3.5s`, `20ms`, `6m0s`. */
export function parseDuration(text: string): number | undefined {
  const trimmed = text.trim();
  if (!/^(\d+(\.\d+)?(ms|h|m|s))+$/.test(trimmed)) return undefined;
  let total = 0;
  for (const [, value, unit] of trimmed.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)) {
    const n = Number(value);
    total +=
      unit === 'h' ? n * 3_600_000 : unit === 'm' ? n * 60_000 : unit === 's' ? n * 1_000 : n;
  }
  return total;
}

function parseInstant(text: string, now: number): number | undefined {
  if (!/^\d{4}-\d{2}-\d{2}T/.test(text.trim())) return undefined;
  const at = Date.parse(text);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}

function parseRetryAfter(text: string, now: number): number | undefined {
  const trimmed = text.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed) * 1_000;
  // HTTP date (IMF-fixdate and the obsolete forms Date.parse accepts).
  if (!/[a-z]/i.test(trimmed)) return undefined;
  const at = Date.parse(trimmed);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}

/** Rate-limit windows: the header with the reset time and the one with what is left. */
const WINDOWS: readonly { reset: string; remaining: string; parse: 'instant' | 'duration' }[] = [
  ...['requests', 'tokens', 'input-tokens', 'output-tokens'].map((w) => ({
    reset: `anthropic-ratelimit-${w}-reset`,
    remaining: `anthropic-ratelimit-${w}-remaining`,
    parse: 'instant' as const,
  })),
  ...['requests', 'tokens'].map((w) => ({
    reset: `x-ratelimit-reset-${w}`,
    remaining: `x-ratelimit-remaining-${w}`,
    parse: 'duration' as const,
  })),
];

/** Statuses whose failure is a rate limit, so a window's reset time is about it. */
const RATE_LIMIT_STATUSES: ReadonlySet<number> = new Set([429, 529]);

function windowHint(headers: Headers, now: number): number | undefined {
  const windows = WINDOWS.flatMap((w) => {
    const raw = headers.get(w.reset);
    if (raw === null) return [];
    const ms = w.parse === 'instant' ? parseInstant(raw, now) : parseDuration(raw);
    if (ms === undefined) return [];
    return [{ ms, exhausted: headers.get(w.remaining)?.trim() === '0' }];
  });
  if (windows.length === 0) return undefined;
  const exhausted = windows.filter((w) => w.exhausted);
  // Every exhausted window must reset before a call can pass; with none named, the soonest.
  if (exhausted.length > 0) return Math.max(...exhausted.map((w) => w.ms));
  return Math.min(...windows.map((w) => w.ms));
}

/**
 * The delay in ms the server asked for, or `undefined`. `now` comes from the clock; `status` is
 * the response's (reset headers count only for 429 and 529).
 */
export function parseRetryHint(headers: Headers, now: number, status: number): number | undefined {
  const ms = headers.get('retry-after-ms');
  if (ms !== null && /^\d+(\.\d+)?$/.test(ms.trim())) return bounded(Number(ms));
  const after = headers.get('retry-after');
  if (after !== null) {
    const parsed = parseRetryAfter(after, now);
    if (parsed !== undefined) return bounded(parsed);
  }
  if (!RATE_LIMIT_STATUSES.has(status)) return undefined;
  const window = windowHint(headers, now);
  return window === undefined ? undefined : bounded(window);
}
