import { describe, expect, it } from 'vitest';
import { eventLoopDelay, processProbe, type DelayHistogram } from './perf-probe';

const NS = 1e6;

/** The histogram of `perf_hooks`: each delay contains the 20 ms of its timer. */
function fakeHistogram() {
  let delays: number[] = [];
  let now = 0;
  const histogram: DelayHistogram = {
    get mean() {
      return (delays.reduce((sum, ms) => sum + ms, 0) / (delays.length || Number.NaN)) * NS;
    },
    get max() {
      return Math.max(0, ...delays) * NS;
    },
    get count() {
      return delays.length;
    },
    percentile(percentile) {
      const sorted = [...delays].sort((a, b) => a - b);
      return (sorted[Math.ceil((percentile / 100) * sorted.length) - 1] ?? 0) * NS;
    },
    reset() {
      delays = [];
    },
  };
  return {
    histogram,
    elapsed: () => now,
    /** Delays that the timer saw. */
    pass(...ms: number[]) {
      delays.push(...ms);
      now += ms.reduce((sum, one) => sum + one, 0);
    },
    /** Time that no delay has. */
    unseen(ms: number) {
      now += ms;
    },
  };
}

describe('event loop delay', () => {
  it('L27 §2: an idle Core is not late, although each delay has the 20 ms of the timer', () => {
    const t = fakeHistogram();
    const delay = eventLoopDelay(t.histogram, t.elapsed);
    t.pass(...Array<number>(50).fill(20));
    expect([delay.lagMs(), delay.loop()]).toMatchObject([0, { p99Ms: 0, maxMs: 0 }]);
    // Nothing was measured since.
    expect([delay.lagMs(), delay.loop()]).toMatchObject([0, { p99Ms: 0, maxMs: 0 }]);
  });

  it('L27 §2: a stall is told once, in the second where it was', () => {
    const t = fakeHistogram();
    const delay = eventLoopDelay(t.histogram, t.elapsed);
    t.pass(...Array<number>(40).fill(20), 220);
    expect(delay.loop()).toEqual({
      p99Ms: 200,
      maxMs: 200,
      count: 41,
      worst: [200, 0, 0, 0, 0, 0],
    });
    t.pass(...Array<number>(50).fill(20));
    expect(delay.loop().maxMs).toBe(0);
  });

  it('L27 §2: a stall that began when the last second was read is not lost', () => {
    const t = fakeHistogram();
    const delay = eventLoopDelay(t.histogram, t.elapsed);
    t.pass(20);
    delay.loop();
    t.unseen(500);
    t.pass(20);
    expect(delay.loop()).toEqual({ p99Ms: 0, maxMs: 460, count: 2, worst: [460, 0] });
  });

  it('L27 §5.4: tells the six longest delays, from which the ten seconds are counted', () => {
    const t = fakeHistogram();
    const delay = eventLoopDelay(t.histogram, t.elapsed);
    t.pass(20, 120, 30, 90, 20, 60, 70, 50, 20);
    expect(delay.loop()).toMatchObject({ count: 9, worst: [100, 70, 50, 40, 30, 10] });
  });

  it('L01 §8: the mean of system.info counts what the other reader took away', () => {
    const t = fakeHistogram();
    const delay = eventLoopDelay(t.histogram, t.elapsed);
    t.pass(20, 60);
    delay.loop();
    t.pass(20, 20);
    expect(delay.lagMs()).toBe(10);
    t.pass(20);
    expect(delay.lagMs()).toBe(0);
  });

  it('L27 §5.3: only KODA_PERF_STRICT=1 is strict, and the process tells what it uses', () => {
    expect(processProbe({}).perf.strict).toBe(false);
    expect(processProbe({ KODA_PERF_STRICT: 'true' }).perf.strict).toBe(false);
    const { perf, eventLoop } = processProbe({ KODA_PERF_STRICT: '1' });
    expect(perf.strict).toBe(true);
    const { cpuMicros, rssBytes, heapUsedBytes } = perf.usage();
    expect(Math.min(cpuMicros, rssBytes, heapUsedBytes)).toBeGreaterThan(0);
    expect(eventLoop.lagMs()).toBeGreaterThanOrEqual(0);
    expect(perf.loop().maxMs).toBeGreaterThanOrEqual(0);
  });
});
