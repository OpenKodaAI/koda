import { SETTINGS_REGISTRY } from '@koda/contracts/settings';
import { isKodaError, type Clock, type KodaError, type RandomSource } from '../kernel';
import type { ProviderFailure } from './error-map';

/**
 * Retry primitives of L04 §5.10 (M2 breakdown §3 D item 7). Run-level use (fallback chain, held
 * runs, mid-stream retry) is M3's; here: classification, full-jitter backoff with an injected
 * random source, the server hint honoured up to 60 s, and a loop on the injected clock.
 */

export const RETRY_LIMITS = {
  /** Retries after the first attempt (setting `providers.maxRetries`, 0–8, default 4). */
  defaultRetries: 4,
  /** L06 row 31 returns an offline run to the scheduler for probing after three attempts. */
  offlineAttempts: 3,
  maxRetries: 8,
  baseMs: 1_000,
  capMs: 30_000,
  /** A longer hint does not sleep in the loop: it triggers the §5.9 fallback with a reset time. */
  hintCeilingMs: 60_000,
} as const;

/** `random(0, min(30 s, 1 s × 2^(n−1)))` before retry `n` (1-based), full jitter. */
export function backoffDelay(retry: number, random: RandomSource): number {
  const ceiling = Math.min(RETRY_LIMITS.capMs, RETRY_LIMITS.baseMs * 2 ** Math.max(0, retry - 1));
  return Math.floor(random() * (ceiling + 1));
}

/** Retryable by L04 §5.10 / §6: the catalogue flag of the mapped code (bad_response: once). */
export function isRetryable(error: KodaError, retriesSoFar: number): boolean {
  if (!error.retryable) return false;
  if (error.code === 'provider.bad_response') return retriesSoFar < 1;
  return true;
}

export type RetryDecision =
  | { kind: 'retry'; delayMs: number }
  /** The hint is over 60 s: stop now, the caller falls back (§5.9) until `resetAt`. */
  | { kind: 'fallback'; resetAt: number }
  | { kind: 'give-up' };

export function decideRetry(input: {
  failure: ProviderFailure;
  /** Retries already made (0 after the first attempt). */
  retriesSoFar: number;
  maxRetries: number;
  random: RandomSource;
  now: number;
}): RetryDecision {
  const { failure, retriesSoFar, maxRetries, random, now } = input;
  const hint = failure.retryAfterMs;
  // A failure that is not retryable (400, auth, context, …) never becomes a fallback because of a
  // header: §5.9 decides what such a failure does.
  if (!isRetryable(failure.error, retriesSoFar)) return { kind: 'give-up' };
  if (hint !== undefined && hint > RETRY_LIMITS.hintCeilingMs)
    return { kind: 'fallback', resetAt: now + hint };
  if (retriesSoFar >= maxRetries) return { kind: 'give-up' };
  return { kind: 'retry', delayMs: hint ?? backoffDelay(retriesSoFar + 1, random) };
}

export type RunRetry = (
  error: KodaError,
  resetAt: number | null,
  retriesSoFar: number,
) => RetryDecision;

/** The native runtime turns a hint into an instant, so time spent recording the attempt counts. */
export function createRunRetry(deps: {
  clock: Clock;
  random: RandomSource;
  maxRetries(): unknown;
}): RunRetry {
  return (error, resetAt, retriesSoFar) => {
    const now = deps.clock.now();
    const configured = SETTINGS_REGISTRY['providers.maxRetries'].schema.safeParse(
      deps.maxRetries(),
    );
    const limit = configured.data ?? RETRY_LIMITS.defaultRetries;
    const maxRetries =
      error.code === 'provider.unreachable' || error.code === 'provider.local_unreachable'
        ? Math.min(limit, RETRY_LIMITS.offlineAttempts - 1)
        : limit;
    return decideRetry({
      failure: { error, retryAfterMs: resetAt === null ? undefined : Math.max(0, resetAt - now) },
      retriesSoFar,
      maxRetries,
      random: deps.random,
      now,
    });
  };
}

export type RetryOutcome<T> =
  | { ok: true; value: T; attempts: number }
  | { ok: false; error: KodaError; attempts: number; fallbackAt?: number };

export interface RetryOptions {
  clock: Clock;
  random: RandomSource;
  maxRetries: number;
  /** Turns a thrown value into a mapped failure (KodaErrors pass with no hint). */
  classify?: (error: unknown) => ProviderFailure;
  signal?: AbortSignal | undefined;
}

function defaultClassify(error: unknown): ProviderFailure {
  if (isKodaError(error)) return { error, retryAfterMs: undefined };
  throw error;
}

function sleep(clock: Clock, ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('aborted', 'AbortError'));
    const cancel = clock.setTimer(ms, () => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    });
    const onAbort = () => {
      cancel();
      reject(new DOMException('aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Calls `fn` until it succeeds or §5.10 says stop. `fn` receives the 1-based attempt number. */
export async function withRetry<T>(
  fn: (attempt: number) => Promise<T>,
  options: RetryOptions,
): Promise<RetryOutcome<T>> {
  const classify = options.classify ?? defaultClassify;
  const maxRetries = Math.min(Math.max(0, options.maxRetries), RETRY_LIMITS.maxRetries);
  for (let attempt = 1; ; attempt += 1) {
    try {
      return { ok: true, value: await fn(attempt), attempts: attempt };
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') throw error;
      const failure = classify(error);
      const decision = decideRetry({
        failure,
        retriesSoFar: attempt - 1,
        maxRetries,
        random: options.random,
        now: options.clock.now(),
      });
      if (decision.kind === 'fallback')
        return { ok: false, error: failure.error, attempts: attempt, fallbackAt: decision.resetAt };
      if (decision.kind === 'give-up')
        return { ok: false, error: failure.error, attempts: attempt };
      await sleep(options.clock, decision.delayMs, options.signal);
    }
  }
}
