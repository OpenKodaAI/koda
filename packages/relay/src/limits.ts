import type { Clock } from './clock';

/** Counters of the relay. All of them live in memory, and none of them is written anywhere. */

const SECOND = 1_000;

/** At most `limit` in any second. */
export interface Rate {
  /** Milliseconds until one more fits. 0 when it fits now. */
  wait(): number;
  take(): void;
}

export function createRate(clock: Clock, limit: number): Rate {
  const times: number[] = [];
  return {
    wait() {
      const now = clock.now();
      const last = times.at(-1);
      // A clock that went back would block for as long as it went.
      if (last !== undefined && last > now) times.length = 0;
      while (times[0] !== undefined && times[0] <= now - SECOND) times.shift();
      const [oldest] = times;
      return oldest === undefined || times.length < limit ? 0 : oldest + SECOND - now;
    },
    take: () => void times.push(clock.now()),
  };
}

/** Addresses that are remembered. The one that was quiet the longest is forgotten first. */
const SOURCES = 1_024;

/** At most `limit` of each source in any second. The result is false for one too many. */
export function createSourceRates(clock: Clock, limit: number): (source: string) => boolean {
  const rates = new Map<string, Rate>();
  return (source) => {
    const rate = rates.get(source) ?? createRate(clock, limit);
    rates.delete(source);
    rates.set(source, rate);
    if (rates.size > SOURCES) {
      const [oldest] = rates.keys();
      if (oldest !== undefined) rates.delete(oldest);
    }
    if (rate.wait() > 0) return false;
    rate.take();
    return true;
  };
}

/**
 * Places for strangers. A new one always gets in and pushes out the oldest of the source that holds
 * the most places. So a flood from one address pushes itself out, and a phone that connects keeps
 * its place for the moment it needs (R4890).
 */
export interface Crowd {
  /** The result gives the place back. */
  enter(source: string, drop: () => void): () => void;
  readonly size: number;
}

export function createCrowd(limit: number): Crowd {
  const waiting = new Set<{ source: string; drop: () => void }>();
  function pushOut(): void {
    const counts = new Map<string, number>();
    for (const { source } of waiting) counts.set(source, (counts.get(source) ?? 0) + 1);
    const most = Math.max(...counts.values());
    for (const one of waiting) {
      if (counts.get(one.source) !== most) continue;
      waiting.delete(one);
      one.drop();
      return;
    }
  }
  return {
    enter(source, drop) {
      if (waiting.size >= limit) pushOut();
      const one = { source, drop };
      waiting.add(one);
      return () => void waiting.delete(one);
    },
    get size() {
      return waiting.size;
    },
  };
}
