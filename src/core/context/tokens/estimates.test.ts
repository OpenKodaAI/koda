import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { UsageEventInput } from '@koda/contracts/entities/usage';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { calibrationStore } from './calibration';
import { estimateCaches, sha256Hex } from './estimates';
import { stepEstimates, usageEstimator } from './step-estimates';
import { o200kCount, truncateToTokens } from './tokenizer';

describe('estimates (L07 §5.3, §2 caches)', () => {
  let t: MigratedTestDb;
  beforeEach(() => {
    t = migratedTestDb();
  });
  afterEach(() => t.close());

  it('counts with o200k and treats special-token text as plain text', () => {
    expect(o200kCount('')).toBe(0);
    expect(o200kCount('hello world')).toBe(2);
    expect(o200kCount('<|endoftext|>')).toBeGreaterThan(1);
  });

  it('truncates to a token budget', () => {
    const text = 'word '.repeat(100);
    const cut = truncateToTokens(text, 10);
    expect(cut.truncated).toBe(true);
    expect(o200kCount(cut.text)).toBeLessThanOrEqual(10);
    expect(truncateToTokens('short', 10)).toEqual({ text: 'short', truncated: false });
  });

  it('caches section estimates by sha256 and trims the oldest rows past the cap', () => {
    const caches = estimateCaches({ db: t.db, clock: t.clock, maxSectionRows: 3 });
    for (const text of ['a one', 'b two', 'c three', 'd four']) {
      caches.section(text);
      t.clock.advance(1_000);
    }
    const hashes = (
      t.db.conn.prepare('select hash from section_token_cache').all() as { hash: string }[]
    ).map((r) => r.hash);
    expect(hashes).toHaveLength(3);
    expect(hashes).not.toContain(sha256Hex('a one'));
    expect(caches.section('d four')).toBe(o200kCount('d four'));
  });

  it('caches message estimates by message id', () => {
    const caches = estimateCaches({ db: t.db, clock: t.clock });
    expect(caches.message('msg_1', 'hello world')).toBe(2);
    // A cached message keeps its count (messages do not change once complete).
    expect(caches.message('msg_1', 'something else entirely')).toBe(2);
  });

  it('the usage estimator answers with the assembled input and the calibrated streamed output', () => {
    const steps = stepEstimates(2);
    const calibration = calibrationStore(t);
    const estimator = usageEstimator({ steps, calibration });
    const event = (stepId: string | undefined) =>
      ({
        modelSlug: 'gpt-x',
        providerBrand: 'openai',
        ...(stepId === undefined ? {} : { attribution: { stepId } }),
      }) as Pick<UsageEventInput, 'modelSlug' | 'providerBrand' | 'attribution'>;
    steps.noteInput('stp_1', 1_234);
    steps.noteOutput('stp_1', 'hello ');
    steps.noteOutput('stp_1', 'world');
    expect(estimator.estimate({ ...base(), ...event('stp_1') })).toEqual({
      inputTokens: 1_234,
      outputTokens: 2,
    });
    expect(estimator.estimate({ ...base(), ...event(undefined) })).toBeNull();
    steps.noteInput('stp_2', 1);
    steps.noteInput('stp_3', 1);
    // Bounded: the oldest step is forgotten.
    expect(estimator.estimate({ ...base(), ...event('stp_1') })).toBeNull();
  });
});

function base(): UsageEventInput {
  return {
    startedAt: 0,
    at: 0,
    idempotencyKey: 'k',
    purpose: 'chat',
    runtime: 'native',
    source: 'api',
    providerId: null,
    credentialId: null,
    providerBrand: 'openai',
    providerLabel: 'OpenAI',
    modelId: 'm',
    modelSlug: 'gpt-x',
    modelLabel: 'X',
    calls: 1,
    usage: null,
    status: 'aborted',
  };
}
