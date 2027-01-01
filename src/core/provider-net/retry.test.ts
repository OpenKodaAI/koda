import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startFakeProviderServer, type FakeProviderServer } from '../../../test/fake-provider-http';
import { FakeClock, KodaError, seededRandom } from '../kernel';
import { failureOf, mapHttpFailure, type ProviderFailure } from './error-map';
import { AIMD, createConcurrencyLimiter } from './limiter';
import { parseDuration, parseRetryHint } from './retry-hints';
import { RETRY_LIMITS, backoffDelay, createRunRetry, decideRetry, withRetry } from './retry';
import { policy, testFunnel, until } from './testing';

const noRedaction = { redact: (text: string) => ({ text, hits: 0 }) };

describe('retry hints (L04 §5.10, m2-verify item 5)', () => {
  const now = Date.UTC(2026, 0, 1);
  const h = (init: Record<string, string>) => new Headers(init);

  it('reads every hint form, first present wins', () => {
    expect(parseRetryHint(h({ 'retry-after-ms': '1500', 'retry-after': '9' }), now, 429)).toBe(
      1_500,
    );
    expect(parseRetryHint(h({ 'retry-after': '2' }), now, 429)).toBe(2_000);
    expect(parseRetryHint(h({ 'retry-after': 'Thu, 01 Jan 2026 00:00:30 GMT' }), now, 429)).toBe(
      30_000,
    );
    expect(
      parseRetryHint(h({ 'anthropic-ratelimit-tokens-reset': '2026-01-01T00:00:05Z' }), now, 429),
    ).toBe(5_000);
    expect(parseRetryHint(h({ 'x-ratelimit-reset-requests': '6m0s' }), now, 429)).toBe(360_000);
    expect(parseRetryHint(h({}), now, 429)).toBeUndefined();
    expect(parseRetryHint(h({ 'retry-after': 'soon' }), now, 429)).toBeUndefined();
    expect(parseRetryHint(h({ 'retry-after': '-5' }), now, 429)).toBeUndefined();
    expect(parseRetryHint(h({ 'retry-after': '99999999999' }), now, 429)).toBe(86_400_000);
  });

  it('parses OpenAI durations', () => {
    expect(parseDuration('20ms')).toBe(20);
    expect(parseDuration('1h2m3.5s')).toBe(3_723_500);
    expect(parseDuration('1x')).toBeUndefined();
  });
});

describe('backoff and decisions (L04 §5.10)', () => {
  it('L06 row 31: three unreachable attempts park the run without changing ordinary retries', () => {
    const retry = createRunRetry({
      clock: new FakeClock(),
      random: seededRandom(42),
      maxRetries: () => 4,
    });
    expect(retry(new KodaError('provider.unreachable'), null, 1).kind).toBe('retry');
    expect(retry(new KodaError('provider.unreachable'), null, 2).kind).toBe('give-up');
    expect(retry(new KodaError('provider.rate_limited'), null, 2).kind).toBe('retry');
    const none = createRunRetry({
      clock: new FakeClock(),
      random: seededRandom(42),
      maxRetries: () => 0,
    });
    expect(none(new KodaError('provider.unreachable'), null, 0).kind).toBe('give-up');
  });

  it('L04 AC 11: backoff for attempts 1-4 stays within [0,1s], [0,2s], [0,4s], [0,8s] (seeded)', () => {
    const random = seededRandom(42);
    for (let round = 0; round < 200; round += 1) {
      [1_000, 2_000, 4_000, 8_000].forEach((ceiling, i) => {
        const delay = backoffDelay(i + 1, random);
        expect(delay).toBeGreaterThanOrEqual(0);
        expect(delay).toBeLessThanOrEqual(ceiling);
      });
    }
    expect(backoffDelay(10, () => 0.999_999)).toBeLessThanOrEqual(RETRY_LIMITS.capMs);
    expect(backoffDelay(1, () => 0)).toBe(0);
  });

  const fail = (
    code: 'provider.rate_limited' | 'provider.auth_failed' | 'provider.bad_response',
    hint?: number,
  ): ProviderFailure => ({
    error: new KodaError(code),
    retryAfterMs: hint,
  });
  const base = { maxRetries: 4, random: () => 0.5, now: 1_000 };

  it('retries only retryable codes, at most maxRetries, bad_response once', () => {
    expect(
      decideRetry({ ...base, failure: fail('provider.auth_failed'), retriesSoFar: 0 }),
    ).toEqual({ kind: 'give-up' });
    expect(
      decideRetry({ ...base, failure: fail('provider.rate_limited'), retriesSoFar: 4 }),
    ).toEqual({ kind: 'give-up' });
    expect(
      decideRetry({ ...base, failure: fail('provider.bad_response'), retriesSoFar: 0 }).kind,
    ).toBe('retry');
    expect(
      decideRetry({ ...base, failure: fail('provider.bad_response'), retriesSoFar: 1 }),
    ).toEqual({ kind: 'give-up' });
    expect(
      decideRetry({ ...base, failure: fail('provider.rate_limited', 2_000), retriesSoFar: 0 }),
    ).toEqual({ kind: 'retry', delayMs: 2_000 });
    expect(
      decideRetry({ ...base, failure: fail('provider.rate_limited', 60_000), retriesSoFar: 0 }),
    ).toEqual({ kind: 'retry', delayMs: 60_000 });
    expect(
      decideRetry({ ...base, failure: fail('provider.rate_limited', 60_001), retriesSoFar: 0 }),
    ).toEqual({ kind: 'fallback', resetAt: 61_001 });
  });
});

describe('hints apply only where they are about the failure (L04 §5.9, §5.10)', () => {
  const now = Date.UTC(2026, 0, 1);
  const decide = (status: number, headers: Record<string, string>, body = '{}') =>
    decideRetry({
      failure: mapHttpFailure({ status, headers: new Headers(headers), body }, noRedaction, now),
      retriesSoFar: 0,
      maxRetries: 4,
      random: () => 0.5,
      now,
    });

  it('a non-retryable failure gives up whatever the headers say (400 means no fallback)', () => {
    const invalid = '{"error":{"type":"invalid_request_error","message":"bad"}}';
    expect(decide(400, { 'x-ratelimit-reset-tokens': '6m0s' }, invalid)).toEqual({
      kind: 'give-up',
    });
    expect(decide(400, { 'retry-after': '600' }, invalid)).toEqual({ kind: 'give-up' });
    expect(decide(401, { 'anthropic-ratelimit-tokens-reset': '2026-01-01T00:10:00Z' })).toEqual({
      kind: 'give-up',
    });
  });

  it('rate-limit reset headers count only on 429/529, and only the exhausted window', () => {
    // No window says it is exhausted: the soonest reset, not the longest.
    expect(
      decide(429, { 'x-ratelimit-reset-requests': '1s', 'x-ratelimit-reset-tokens': '6m0s' }),
    ).toEqual({ kind: 'retry', delayMs: 1_000 });
    // The tokens window is the one at zero: its reset is the hint (over 60 s → fallback).
    expect(
      decide(429, {
        'x-ratelimit-reset-requests': '1s',
        'x-ratelimit-reset-tokens': '6m0s',
        'x-ratelimit-remaining-requests': '12',
        'x-ratelimit-remaining-tokens': '0',
      }),
    ).toEqual({ kind: 'fallback', resetAt: now + 360_000 });
    expect(
      decide(529, {
        'anthropic-ratelimit-requests-reset': '2026-01-01T00:00:02Z',
        'anthropic-ratelimit-tokens-reset': '2026-01-01T00:05:00Z',
        'anthropic-ratelimit-requests-remaining': '0',
        'anthropic-ratelimit-tokens-remaining': '900',
      }),
    ).toEqual({ kind: 'retry', delayMs: 2_000 });
    // retry-after wins over the informational windows.
    expect(decide(429, { 'retry-after': '3', 'x-ratelimit-reset-tokens': '6m0s' })).toEqual({
      kind: 'retry',
      delayMs: 3_000,
    });
  });

  it('a 5xx ignores the per-minute windows sent on every response and retries with backoff', () => {
    const out = decide(500, {
      'x-ratelimit-reset-requests': '90s',
      'anthropic-ratelimit-tokens-reset': '2026-01-01T00:01:30Z',
    });
    expect(out.kind).toBe('retry');
    expect(out.kind === 'retry' && out.delayMs <= 1_000).toBe(true);
    // A 503 with retry-after keeps it (servers send it when overloaded).
    expect(decide(503, { 'retry-after': '5' })).toEqual({ kind: 'retry', delayMs: 5_000 });
  });
});

describe('retry loop against the fake provider (L04 AC 10)', () => {
  let server: FakeProviderServer;
  beforeEach(async () => {
    server = await startFakeProviderServer();
  });
  afterEach(() => server.close());

  let classified = 0;
  async function call(t: ReturnType<typeof testFunnel>) {
    const { response } = await t.funnel.send({ url: `${server.url}/v1/models` }, policy());
    if (!response.ok) {
      const failure = await failureOf(response, noRedaction, t.clock.now());
      throw Object.assign(new Error('http failure'), { failure });
    }
    await response.arrayBuffer();
    return response.status;
  }
  const classify = (e: unknown): ProviderFailure => {
    classified += 1;
    return (e as { failure: ProviderFailure }).failure;
  };
  beforeEach(() => {
    classified = 0;
  });

  it('L04 AC 10: 429 + retry-after: 2 then 200 succeeds after ≥ 2 s with 2 attempts', async () => {
    const t = testFunnel();
    server.script('GET', '/v1/models', {
      status: 429,
      json: { error: { type: 'rate_limit_error' } },
      headers: { 'retry-after': '2' },
    });
    const start = t.clock.now();
    const pending = withRetry(() => call(t), {
      clock: t.clock,
      random: seededRandom(1),
      maxRetries: 4,
      classify,
    });
    await until(() => classified === 1);
    expect(t.clock.pendingTimers()).toBe(1);
    t.clock.advance(1_999);
    expect(server.requests).toHaveLength(1);
    t.clock.advance(1);
    const outcome = await pending;
    expect(outcome).toEqual({ ok: true, value: 200, attempts: 2 });
    expect(t.clock.now() - start).toBeGreaterThanOrEqual(2_000);
  });

  it('L04 AC 10: with retry-after: 120 no sleep occurs and the fallback triggers', async () => {
    const t = testFunnel();
    server.script('GET', '/v1/models', {
      status: 429,
      json: {},
      headers: { 'retry-after': '120' },
    });
    const outcome = await withRetry(() => call(t), {
      clock: t.clock,
      random: seededRandom(1),
      maxRetries: 4,
      classify,
    });
    expect(outcome).toMatchObject({ ok: false, attempts: 1, fallbackAt: t.clock.now() + 120_000 });
    expect(t.clock.pendingTimers()).toBe(0);
    expect(server.requests).toHaveLength(1);
  });

  it('gives up on a non-retryable failure at once', async () => {
    const t = testFunnel();
    server.script('GET', '/v1/models', { status: 401, json: { error: 'bad key' } });
    const outcome = await withRetry(() => call(t), {
      clock: t.clock,
      random: seededRandom(1),
      maxRetries: 4,
      classify,
    });
    expect(outcome).toMatchObject({ ok: false, attempts: 1 });
    expect(outcome.ok ? '' : outcome.error.code).toBe('provider.auth_failed');
  });
});

describe('AIMD limiter (L04 §5.10)', () => {
  it('L04 AC 42 (limiter half): a 429 lowers max_in_flight 4 to 2 for 60 s, then +1 per successful minute', async () => {
    const clock = new FakeClock();
    const limiter = createConcurrencyLimiter(clock);
    const slot = await limiter.acquire('prv_a', 4);
    expect(limiter.limit('prv_a')).toBe(4);
    slot.release({ rateLimited: true });
    expect(limiter.limit('prv_a')).toBe(2);
    const success = async () => (await limiter.acquire('prv_a', 4)).release();
    clock.advance(AIMD.cutMs - 1);
    await success();
    expect(limiter.limit('prv_a')).toBe(2);
    clock.advance(1);
    await success();
    expect(limiter.limit('prv_a')).toBe(2);
    clock.advance(60_000);
    await success();
    expect(limiter.limit('prv_a')).toBe(3);
    clock.advance(30_000);
    await success();
    expect(limiter.limit('prv_a')).toBe(3);
    clock.advance(30_000);
    await success();
    expect(limiter.limit('prv_a')).toBe(4);
    clock.advance(600_000);
    await success();
    expect(limiter.limit('prv_a')).toBe(4);
  });

  it('a burst of 429s inside one cut window halves the limit once, not per response', async () => {
    const clock = new FakeClock();
    const limiter = createConcurrencyLimiter(clock);
    const slots = await Promise.all([1, 2, 3, 4].map(() => limiter.acquire('prv_c', 4)));
    for (const slot of slots) slot.release({ rateLimited: true });
    expect(limiter.limit('prv_c')).toBe(2);
    clock.advance(AIMD.cutMs - 1);
    (await limiter.acquire('prv_c', 4)).release({ rateLimited: true });
    expect(limiter.limit('prv_c')).toBe(2);
    // A 429 after the window is a new signal: it cuts again.
    clock.advance(1);
    (await limiter.acquire('prv_c', 4)).release({ rateLimited: true });
    expect(limiter.limit('prv_c')).toBe(1);
  });

  it('queues calls over the limit in order and honours abort', async () => {
    const limiter = createConcurrencyLimiter(new FakeClock());
    const first = await limiter.acquire('prv_b', 1);
    const order: string[] = [];
    const second = limiter.acquire('prv_b', 1).then((s) => (order.push('second'), s));
    const controller = new AbortController();
    const aborted = limiter.acquire('prv_b', 1, controller.signal);
    const third = limiter.acquire('prv_b', 1).then((s) => (order.push('third'), s));
    controller.abort();
    await expect(aborted).rejects.toMatchObject({ name: 'AbortError' });
    expect(limiter.inFlight('prv_b')).toBe(1);
    first.release();
    (await second).release();
    (await third).release();
    expect(order).toEqual(['second', 'third']);
    expect(limiter.inFlight('prv_b')).toBe(0);
  });
});
