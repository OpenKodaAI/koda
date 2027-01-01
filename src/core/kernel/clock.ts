/**
 * The only source of time in the Core (AGENTS.md rule 4). Logic takes a `Clock`; production uses
 * `realClock`, tests use `FakeClock` and advance it explicitly.
 */
export type CancelTimer = () => void;

export interface Clock {
  /** UTC milliseconds. For a time that is shown, stored or compared with one of another program. */
  now(): number;
  /**
   * Whole milliseconds since a start that means nothing. The time service, the person and a resume
   * set `now` and not this, so intervals are measured with it (R5204).
   */
  monotonic(): number;
  /**
   * Runs `fn` once after `ms`; returns a function that cancels it. Who sets a timer handles what
   * its work throws: nobody else can set the next one. `realClock` only keeps the process alive.
   */
  setTimer(ms: number, fn: () => void): CancelTimer;
  /**
   * The machine's IANA time zone (`Europe/Lisbon`), for local-day buckets and "today" (L21 §2.1
   * `local_bucket`; M2 breakdown §6 Q20). The `timezone` setting, when set, wins over it.
   */
  zone(): string;
  /**
   * Makes `zone` read the machine's zone again. The runtime keeps the first answer until this call,
   * and no event says that the zone changed (L21 §5.6, R4673).
   */
  refreshZone?(): void;
}

/** The zone the host reports, `UTC` when it reports none. */
function hostZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

/** A write to `TZ` is what makes Node ask the system again, also when it writes no new value. */
function refreshHostZone(): void {
  const fixed = process.env.TZ;
  if (fixed === undefined) delete process.env.TZ;
  else process.env.TZ = fixed;
}

let timerError = (error: unknown): void => {
  const { name = 'unknown', code } = (error ?? {}) as { name?: string; code?: unknown };
  process.stderr.write(`timer callback failed: ${typeof code === 'string' ? code : name}\n`);
};

/**
 * Where `realClock` reports what a callback threw. There is one for the process, as there is one
 * `realClock`: the logger itself needs the clock. Until it is set, stderr gets the code alone.
 */
export function onTimerError(report: (error: unknown) => void): void {
  timerError = report;
}

/**
 * Runs the callback of a timer. Nothing waits for it, so a throw or a rejection would end the whole
 * process (R5767). It is reported, as a throwing handler of the event bus is.
 */
export function runTimer(fn: () => unknown): void {
  try {
    const result = fn();
    if (result instanceof Promise) result.catch((error: unknown) => timerError(error));
  } catch (error) {
    timerError(error);
  }
}

export const realClock: Clock = {
  now: () => Date.now(),
  monotonic: () => Math.floor(performance.now()),
  zone: hostZone,
  refreshZone: refreshHostZone,
  setTimer(ms, fn) {
    const handle = setTimeout(() => runTimer(fn), ms);
    return () => clearTimeout(handle);
  },
};

/** ISO-8601 form used when exposing times (L00 §4.1). */
export function toIso(ms: number): string {
  return new Date(ms).toISOString();
}

const DAY_SEARCH_MS = 26 * 3_600_000;

/** First instant of the next local day, including days shortened or extended by DST. */
export function nextDayBoundary(at: number, dayOf: (t: number) => string): number {
  const today = dayOf(at);
  let lo = at;
  let hi = at + DAY_SEARCH_MS;
  if (dayOf(hi) === today) return hi;
  while (hi - lo > 1) {
    const mid = lo + Math.floor((hi - lo) / 2);
    if (dayOf(mid) === today) lo = mid;
    else hi = mid;
  }
  return hi;
}

interface PendingTimer {
  at: number;
  order: number;
  fn: () => void;
}

/**
 * A manually driven clock. Timers fire, in order, when `advance` passes their due time. A callback
 * that throws makes `advance` throw, unlike `realClock`: there the Core lives on without the next
 * timer, and a test must see that (R5767). A promise that rejects fails the test as unhandled.
 */
export class FakeClock implements Clock {
  /** Since the start of the clock. The timers count with it. */
  private elapsed = 0;
  /** `now` of the start. `setWall` moves it. */
  private origin: number;
  private timers = new Set<PendingTimer>();
  private order = 0;
  private currentZone: string;

  constructor(start = Date.UTC(2026, 0, 1), zone = 'UTC') {
    this.origin = start;
    this.currentZone = zone;
  }

  now(): number {
    return this.origin + this.elapsed;
  }

  monotonic(): number {
    return this.elapsed;
  }

  zone(): string {
    return this.currentZone;
  }

  /** Moves the machine to another time zone (a traveller's laptop, L21 §5.3). */
  setZone(zone: string): void {
    this.currentZone = zone;
  }

  setTimer(ms: number, fn: () => void): CancelTimer {
    const timer: PendingTimer = { at: this.elapsed + Math.max(0, ms), order: this.order++, fn };
    this.timers.add(timer);
    return () => this.timers.delete(timer);
  }

  /** Moves time forward, firing due timers (including ones they schedule) in due order. */
  advance(ms: number): void {
    const target = this.elapsed + ms;
    for (;;) {
      const next = [...this.timers]
        .filter((t) => t.at <= target)
        .sort((a, b) => a.at - b.at || a.order - b.order)[0];
      if (!next) break;
      this.timers.delete(next);
      this.elapsed = Math.max(this.elapsed, next.at);
      next.fn();
    }
    this.elapsed = target;
  }

  /**
   * Moves time forward as a computer that slept: timers due meanwhile fire once, at the end. Use it
   * for days, which `advance` would fill with every pass of every periodic timer.
   */
  sleep(ms: number): void {
    this.elapsed += ms;
    this.advance(0);
  }

  /** Time passes until `ms`, and no timer fires. */
  set(ms: number): void {
    this.elapsed += ms - this.now();
  }

  /** The time service or the person sets the clock. No time passes, and the timers stay as they are. */
  setWall(ms: number): void {
    this.origin = ms - this.elapsed;
  }

  pendingTimers(): number {
    return this.timers.size;
  }

  /** Milliseconds until the earliest pending timer is due, `undefined` when none is pending. */
  nextDueIn(): number | undefined {
    let earliest: number | undefined;
    for (const timer of this.timers) {
      if (earliest === undefined || timer.at < earliest) earliest = timer.at;
    }
    return earliest === undefined ? undefined : Math.max(0, earliest - this.elapsed);
  }
}
