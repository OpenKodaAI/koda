import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import {
  RATIO_MAX,
  RATIO_MIN,
  calibrationStore,
  familyOfBrand,
  initialRatio,
  nextRatio,
} from './calibration';

describe('calibration (L07 §5.3)', () => {
  let t: MigratedTestDb;
  beforeEach(() => {
    t = migratedTestDb();
  });
  afterEach(() => t.close());

  it('L07 AC 6: the ratio moves by the EMA rule', () => {
    const store = calibrationStore(t);
    expect(store.ratio('gpt-x', 'openai')).toBe(1.0);
    // 0.8 · 1.0 + 0.2 · (1,200 / 1,000) = 1.04
    expect(store.record('gpt-x', 'openai', 1_000, 1_200)).toBeCloseTo(1.04, 10);
    // 0.8 · 1.04 + 0.2 · (900 / 1,000) = 1.012
    expect(store.record('gpt-x', 'openai', 1_000, 900)).toBeCloseTo(1.012, 10);
    expect(store.ratio('gpt-x', 'openai')).toBeCloseTo(1.012, 10);
    const row = t.db.conn
      .prepare('select ratio, samples from token_calibration where model_slug = ?')
      .get('gpt-x') as { ratio: number; samples: number };
    expect(row.samples).toBe(2);
  });

  it('L07 AC 6: the ratio stays within 0.5–2.0 however far the reports are', () => {
    const store = calibrationStore(t);
    for (let i = 0; i < 50; i += 1) store.record('m', 'anthropic', 100, 100_000);
    expect(store.ratio('m', 'anthropic')).toBe(RATIO_MAX);
    for (let i = 0; i < 50; i += 1) store.record('m', 'anthropic', 100_000, 1);
    expect(store.ratio('m', 'anthropic')).toBe(RATIO_MIN);
    expect(store.scale('m', 'anthropic', 0.01)).toBe(RATIO_MIN);
  });

  it('L07 AC 6: unusable samples (no estimate, negative or non-finite report) leave the ratio', () => {
    expect(nextRatio(1.1, 0, 500)).toBeNull();
    expect(nextRatio(1.1, 500, -1)).toBeNull();
    expect(nextRatio(1.1, 500, Number.NaN)).toBeNull();
    const store = calibrationStore(t);
    expect(store.record('m', 'google', 0, 10)).toBe(1.05);
  });

  it('initial ratios by family: OpenAI 1.00, Anthropic 1.10, Google 1.05, others 1.10', () => {
    expect(initialRatio('openai')).toBe(1.0);
    expect(initialRatio('anthropic')).toBe(1.1);
    expect(initialRatio('google')).toBe(1.05);
    expect(initialRatio('other')).toBe(1.1);
    expect(familyOfBrand('anthropic')).toBe('anthropic');
    expect(familyOfBrand('openrouter')).toBe('other');
  });
});
