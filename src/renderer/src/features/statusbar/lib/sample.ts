import type { StatusSnapshotEntity } from '@/services';

/** The sampler reads every 15 s behind a visible bar and every 2 s for the open popover (L22 §4.1). */
export const STALE_AFTER_MS = { background: 45_000, detail: 30_000 } as const;

export type MachineSample = Pick<
  StatusSnapshotEntity,
  'memoryBytes' | 'cpuPercent' | 'processes' | 'sampledAt'
>;

/** True when a sample is too old to be shown as the present (L22 AC 33). */
export function isStaleSample(sampledAt: string | null, now: number, detail: boolean): boolean {
  if (sampledAt === null) return false;
  return now - Date.parse(sampledAt) > STALE_AFTER_MS[detail ? 'detail' : 'background'];
}

/** What the bar may show now: an old sample becomes unknown and keeps only its time. */
export function sampleAt(sample: MachineSample, now: number, detail: boolean): MachineSample {
  return isStaleSample(sample.sampledAt, now, detail)
    ? { memoryBytes: null, cpuPercent: null, processes: null, sampledAt: sample.sampledAt }
    : sample;
}
