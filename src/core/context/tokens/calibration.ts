import type { Db } from '../../db';
import type { Clock } from '../../kernel';

/**
 * Per-model calibration of the local estimate (L07 §5.3, AC 6): `token_calibration` holds one
 * ratio per model slug, moved by `ratio ← 0.8·ratio + 0.2·(reported / estimated)` and clamped to
 * 0.5–2.0. An unseen model starts at its family's ratio.
 */

export type ProviderFamily = 'openai' | 'anthropic' | 'google' | 'other';

export const RATIO_MIN = 0.5;
export const RATIO_MAX = 2.0;
const KEEP = 0.8;

const INITIAL: Record<ProviderFamily, number> = {
  openai: 1.0,
  anthropic: 1.1,
  google: 1.05,
  other: 1.1,
};

export function initialRatio(family: ProviderFamily): number {
  return INITIAL[family];
}

/** Family of a provider brand (L04 brands): the calibration start and the cache dialect. */
export function familyOfBrand(brand: string): ProviderFamily {
  if (brand === 'openai') return 'openai';
  if (brand === 'anthropic') return 'anthropic';
  if (brand === 'google') return 'google';
  return 'other';
}

export function clampRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return RATIO_MAX;
  return Math.min(RATIO_MAX, Math.max(RATIO_MIN, ratio));
}

/** One EMA step; `null` when the sample cannot move the ratio (no estimate or no report). */
export function nextRatio(current: number, estimated: number, reported: number): number | null {
  if (!(estimated > 0) || !(reported >= 0) || !Number.isFinite(reported)) return null;
  return clampRatio(KEEP * current + (1 - KEEP) * (reported / estimated));
}

export interface CalibrationStore {
  ratio(modelSlug: string, family: ProviderFamily): number;
  /** Applies one sample; returns the new ratio (unchanged when the sample is unusable). */
  record(modelSlug: string, family: ProviderFamily, estimated: number, reported: number): number;
  /** Multiplies the ratio (L07 §6 overflow row, M4) within the clamp. */
  scale(modelSlug: string, family: ProviderFamily, factor: number): number;
}

interface Row {
  ratio: number;
  samples: number;
}

export function calibrationStore(deps: { db: Db; clock: Clock }): CalibrationStore {
  const { db, clock } = deps;
  const read = (slug: string): Row | undefined =>
    db.conn
      .prepare('select ratio, samples from token_calibration where model_slug = ?')
      .get(slug) as Row | undefined;
  const write = (slug: string, ratio: number, samples: number) =>
    db.write((tx) =>
      tx.conn
        .prepare(
          `insert into token_calibration (model_slug, ratio, samples, updated_at)
           values (?, ?, ?, ?)
           on conflict (model_slug) do update set
             ratio = excluded.ratio, samples = excluded.samples, updated_at = excluded.updated_at`,
        )
        .run(slug, ratio, samples, clock.now()),
    );
  const current = (slug: string, family: ProviderFamily) =>
    clampRatio(read(slug)?.ratio ?? initialRatio(family));

  return {
    ratio: current,
    record(slug, family, estimated, reported) {
      const row = read(slug);
      const now = clampRatio(row?.ratio ?? initialRatio(family));
      const next = nextRatio(now, estimated, reported);
      if (next === null) return now;
      write(slug, next, (row?.samples ?? 0) + 1);
      return next;
    },
    scale(slug, family, factor) {
      const row = read(slug);
      const next = clampRatio(current(slug, family) * factor);
      write(slug, next, row?.samples ?? 0);
      return next;
    },
  };
}
