import type { StatusSnapshotEntity } from '@/services';

/** The limits of one connection, as `status.watch` sends them (L22 §5.5). */
export type UsageLimits = StatusSnapshotEntity['usage'][number];
type UsageLimitWindow = UsageLimits['windows'][number];
/** A window the provider gave a figure for. */
export type KnownLimit = UsageLimitWindow & { used: number };

export type UsageTone = 'neutral' | 'warning' | 'danger';

export const WARN_AT = 0.8;
export const CRITICAL_AT = 0.95;

/** Neutral below 80% used, warning from 80%, danger from 95%. */
export function usageTone(used: number): UsageTone {
  if (used >= CRITICAL_AT) return 'danger';
  if (used >= WARN_AT) return 'warning';
  return 'neutral';
}

const rank: Record<UsageTone, number> = { neutral: 0, warning: 1, danger: 2 };

/** The louder of several tones. */
export function worstTone(tones: UsageTone[]): UsageTone {
  return tones.reduce<UsageTone>(
    (worst, tone) => (rank[tone] > rank[worst] ? tone : worst),
    'neutral',
  );
}

/** Seconds until a window starts again; `null` when the provider gives no time. */
export function secondsLeft(window: Pick<UsageLimitWindow, 'resetsAt'>, now: number) {
  return window.resetsAt === null ? null : (Date.parse(window.resetsAt) - now) / 1_000;
}

/** The windows with a figure, tightest first; ties reset sooner first. */
export function knownLimits(limits: Pick<UsageLimits, 'windows'>): KnownLimit[] {
  const reset = (window: KnownLimit) =>
    window.resetsAt === null ? Number.POSITIVE_INFINITY : Date.parse(window.resetsAt);
  return limits.windows
    .filter((window): window is KnownLimit => window.used !== null)
    .sort((a, b) => b.used - a.used || Math.sign(reset(a) - reset(b)) || 0);
}

/** The ratio to print: used, or what is left. */
export function displayRatio(used: number, mode: 'used' | 'remaining'): number {
  const clamped = Math.min(1, Math.max(0, used));
  return mode === 'used' ? clamped : 1 - clamped;
}

/** When the oldest figure of a chip was read, for "as of {time}". */
export function observedAt(limits: Pick<UsageLimits, 'windows'>): string | null {
  return (
    knownLimits(limits)
      .flatMap((window) => window.observedAt ?? [])
      .sort()[0] ?? null
  );
}

/**
 * The chips at this moment, most constrained first and unknown ones last. A window past its reset
 * is unknown (never "0% used") until the Core sends the new figure; nothing else changes with time.
 */
export function chipsAt(usage: readonly UsageLimits[], now: number): UsageLimits[] {
  const tightest = (chip: UsageLimits) => knownLimits(chip)[0]?.used ?? -1;
  return usage
    .map((chip): UsageLimits => {
      const windows = chip.windows.map((window) => {
        const left = secondsLeft(window, now);
        return left !== null && left <= 0 ? { ...window, used: null, resetsAt: null } : window;
      });
      const known = windows.some((window) => window.used !== null);
      return { ...chip, windows, state: known ? chip.state : 'unknown' };
    })
    .sort((a, b) => tightest(b) - tightest(a));
}
