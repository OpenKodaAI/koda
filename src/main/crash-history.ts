/** Timing of the supervisor (L01 §4.1); main has no access to the Core's kernel clock. */
export interface MainClock {
  now(): number;
  /** Whole milliseconds that nobody sets, for intervals (as the kernel clock of the Core). */
  monotonic(): number;
  /** Runs `fn` once after `ms`; returns a canceller. */
  setTimer(ms: number, fn: () => void): () => void;
}

export const realMainClock: MainClock = {
  now: () => Date.now(),
  monotonic: () => Math.floor(performance.now()),
  setTimer(ms, fn) {
    const handle = setTimeout(fn, ms);
    return () => clearTimeout(handle);
  },
};

/** L01 §4.1 backoff delays (cap 30 s); reset after 10 minutes in `running`. */
export const BACKOFF_MS = [500, 1_000, 2_000, 4_000, 8_000, 16_000, 30_000] as const;
export const BACKOFF_RESET_AFTER_MS = 10 * 60 * 1_000;
/** 5 crashes within 120 s → safe mode. */
export const CRASH_LOOP = { count: 5, windowMs: 120_000 } as const;
/** 3 safe-mode crashes within 60 s → failed. */
export const SAFE_CRASH_LOOP = { count: 3, windowMs: 60_000 } as const;

/**
 * Crash counting of the supervisor: the normal history decides safe mode and the backoff delay,
 * the safe-mode history decides `failed`.
 */
export class CrashHistory {
  private crashes: number[] = [];
  private safeCrashes: number[] = [];
  private consecutive = 0;

  constructor(private readonly clock: MainClock) {}

  /** A crash outside safe mode; returns the backoff delay before the next start. */
  crash(): number {
    this.crashes.push(this.clock.now());
    const delay = BACKOFF_MS[Math.min(this.consecutive, BACKOFF_MS.length - 1)] ?? 30_000;
    this.consecutive += 1;
    return delay;
  }

  /** A crash in safe mode; true when it makes 3 within 60 s. */
  safeCrash(): boolean {
    const now = this.clock.now();
    this.safeCrashes = this.safeCrashes.filter((at) => now - at < SAFE_CRASH_LOOP.windowMs);
    this.safeCrashes.push(now);
    return this.safeCrashes.length >= SAFE_CRASH_LOOP.count;
  }

  /** At least 5 crashes in the last 120 s. */
  isLooping(): boolean {
    const now = this.clock.now();
    this.crashes = this.crashes.filter((at) => now - at < CRASH_LOOP.windowMs);
    return this.crashes.length >= CRASH_LOOP.count;
  }

  /** The Core ran `BACKOFF_RESET_AFTER_MS` without a crash. */
  resetBackoff(): void {
    this.consecutive = 0;
  }

  clear(): void {
    this.crashes = [];
    this.safeCrashes = [];
    this.consecutive = 0;
  }
}
