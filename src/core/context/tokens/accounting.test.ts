import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, seedSession, type MigratedTestDb } from '../../db/testing';
import { isKodaError } from '../../kernel';
import { testProfile } from '../testing';
import { createTokenAccounting } from './accounting';
import { calibrationStore } from './calibration';
import { scaleToTotal } from './categories';
import { stepEstimates } from './step-estimates';
import { o200kCount } from './tokenizer';

function setup(t: MigratedTestDb) {
  const calibration = calibrationStore(t);
  const steps = stepEstimates();
  return {
    accounting: createTokenAccounting({ db: t.db, clock: t.clock, calibration, steps }),
    calibration,
  };
}

const limit = (contextWindow: number) => ({
  profile: testProfile({ contextWindow, maxOutput: 64_000 }),
  agentMaxOutputTokens: null,
});

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    return isKodaError(error) ? error.code : 'not-koda';
  }
  return 'ok';
}

describe('token accounting (L07 §5.3)', () => {
  let t: MigratedTestDb;
  beforeEach(() => {
    t = migratedTestDb();
  });
  afterEach(() => t.close());

  it('L07 AC 5: after a call, category tokens sum exactly to the reported input total', () => {
    const { accounting } = setup(t);
    const { sessionId } = seedSession(t.db, t.ids);
    const usage = accounting.recordReported({
      sessionId,
      assembled: {
        categories: { tools: 3_331, system: 2_017, messages: 9_999, files: 1 },
        rawTokens: 14_000,
      },
      modelSlug: 'claude-test',
      family: 'anthropic',
      modelId: 'prv_01JM0CK0000000000000000001:claude-test',
      limit: limit(200_000),
      autoCompact: 'auto',
      reported: {
        inputTokens: 1_234,
        cacheReadTokens: 12_000,
        cacheWrite5mTokens: 777,
        cacheWrite1hTokens: 3,
      },
      asOfSeq: 7,
    });
    const sum = usage.categories.reduce((acc, c) => acc + c.tokens, 0);
    expect(sum).toBe(1_234 + 12_000 + 777 + 3);
    expect(usage.limitTokens).toBe(200_000);
    expect(usage.bufferTokens).toBe(28_000);
    expect(usage.autoCompactAt).toBe('auto');
    const row = t.db.conn
      .prepare('select source, used_tokens, as_of_seq from context_snapshots where session_id = ?')
      .get(sessionId) as { source: string; used_tokens: number; as_of_seq: number };
    expect(row).toEqual({ source: 'provider', used_tokens: sum, as_of_seq: 7 });
    expect(accounting.contextUsage(sessionId)).toEqual(usage);
  });

  it('L07 AC 5: largest-remainder scaling is exact for awkward totals and keeps zero categories out', () => {
    for (const total of [0, 1, 2, 3, 97, 10_001, 123_457]) {
      const scaled = scaleToTotal({ tools: 1, system: 1, messages: 1, memory: 0 }, total);
      expect(Object.values(scaled).reduce((a, b) => a + (b ?? 0), 0)).toBe(total);
      expect(scaled.memory).toBeUndefined();
    }
    expect(scaleToTotal({}, 50)).toEqual({ messages: 50 });
  });

  it('L07 AC 6: a reported call moves the model ratio from the uncalibrated estimate', () => {
    const { accounting, calibration } = setup(t);
    const { sessionId } = seedSession(t.db, t.ids);
    accounting.recordReported({
      sessionId,
      assembled: { categories: { messages: 1_100 }, rawTokens: 1_000 },
      modelSlug: 'claude-test',
      family: 'anthropic',
      modelId: 'prv_01JM0CK0000000000000000001:claude-test',
      limit: limit(200_000),
      autoCompact: 'off',
      reported: { inputTokens: 1_500 },
      asOfSeq: 1,
    });
    // 0.8 · 1.10 + 0.2 · 1.5 = 1.18
    expect(calibration.ratio('claude-test', 'anthropic')).toBeCloseTo(1.18, 10);
    expect(accounting.ratio('claude-test', 'anthropic')).toBeCloseTo(1.18, 10);
  });

  it('L07 AC 26: a message estimated above 50 % of the window is refused with context.message_too_large', () => {
    const { accounting } = setup(t);
    const word = 'alpha ';
    const perWord = o200kCount(word.repeat(100)) / 100;
    const small = word.repeat(Math.floor(15_000 / perWord));
    const large = word.repeat(Math.ceil(17_000 / perWord));
    expect(codeOf(() => accounting.assertMessageFits(small, limit(32_000)))).toBe('ok');
    expect(codeOf(() => accounting.assertMessageFits(large, limit(32_000)))).toBe(
      'context.message_too_large',
    );
    // The model's calibration counts: at ratio 2.0 the smaller message no longer fits.
    for (let i = 0; i < 40; i += 1) accounting.calibrate('m', 100, 1_000, 'openai');
    expect(
      codeOf(() =>
        accounting.assertMessageFits(small, limit(32_000), { slug: 'm', family: 'openai' }),
      ),
    ).toBe('context.message_too_large');
  });

  it('contextUsage is null for a session with no snapshot', () => {
    const { accounting } = setup(t);
    expect(accounting.contextUsage('ses_01JM0CK0000000000000000000')).toBeNull();
  });
});
