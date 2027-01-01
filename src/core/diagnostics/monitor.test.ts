import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  PERF_SAMPLES_MAX,
  PerfReportSchema,
  SLOW_OPERATIONS_MAX,
} from '@koda/contracts/entities/release';
import { migratedTestDb } from '../db/testing';
import { statementName } from './guard';
import { createDiagnosticsService, createPerfMonitor, type LoopDelay, type PerfProbe } from '.';

let t: ReturnType<typeof migratedTestDb>;
beforeEach(() => {
  t = migratedTestDb();
});
afterEach(() => t.close());

/** A Core whose statements take the time that `nap(ms)` in them names. */
function monitored(strict = false) {
  let extra = 0;
  const loop: LoopDelay = { p99Ms: 0, maxMs: 0, count: 50, worst: [] };
  const usage = { cpuMicros: 0, rssBytes: 1_000, heapUsedBytes: 500 };
  const probe: PerfProbe = {
    elapsed: () => t.clock.monotonic() + extra,
    loop: () => ({ ...loop }),
    usage: () => ({ ...usage }),
    strict,
  };
  const events: { metric: string; valueMs: number; budgetMs: number }[] = [];
  const monitor = createPerfMonitor({
    ...{ clock: t.clock, logger: t.logger, probe },
    exceeded: (event) => void events.push(event),
  });
  t.db.conn.function('nap', (ms: number) => {
    extra += ms;
    return ms;
  });
  t.db.observe(monitor.observer);
  const nap = (ms: number) => t.db.conn.prepare('select nap(?)').get(ms);
  return { monitor, events, nap, loop, usage };
}

describe('statement guard', () => {
  it('L27 AC 7: a statement of 20 ms is a slow one, and speaks once in ten minutes', () => {
    const { monitor, events, nap } = monitored();
    nap(16);
    expect([monitor.slow(), events]).toEqual([[], []]);
    nap(20);
    nap(20);
    expect(monitor.slow()).toEqual([
      { at: expect.any(String), kind: 'sql', name: 'select nap(?)', ms: 20 },
      { at: expect.any(String), kind: 'sql', name: 'select nap(?)', ms: 20 },
    ]);
    expect(events).toEqual([{ metric: 'db.statement', valueMs: 20, budgetMs: 16 }]);
    t.clock.advance(599_000);
    nap(20);
    expect(events).toHaveLength(1);
    t.clock.advance(1_001);
    nap(21);
    expect(events).toHaveLength(2);
  });

  it('L27 AC 7: a durable transaction of 40 ms is none, and one of 61 ms is', () => {
    const { monitor, events } = monitored();
    const durable = (ms: number) =>
      t.db.writeDurable((tx) => tx.conn.prepare('select nap(?)').get(ms));
    durable(40);
    expect([monitor.slow(), events]).toEqual([[], []]);
    durable(61);
    expect(monitor.slow()).toEqual([
      expect.objectContaining({ kind: 'sql', name: 'durable transaction', ms: 61 }),
    ]);
    expect(events).toEqual([{ metric: 'db.durable', valueMs: 61, budgetMs: 60 }]);
  });

  it('L27 AC 7: with KODA_PERF_STRICT=1 the statement throws and its transaction rolls back', () => {
    const { nap, monitor } = monitored(true);
    expect(() => nap(20)).toThrow(expect.objectContaining({ code: 'core.internal' }));
    expect(monitor.slow()).toHaveLength(1);
    expect(() =>
      t.db.write(({ conn }) => {
        conn.prepare("insert into kernel_meta values ('slow', '1', 0)").run();
        conn.prepare('select nap(?)').get(20);
      }),
    ).toThrow(expect.objectContaining({ code: 'core.internal' }));
    expect(t.db.conn.prepare("select 1 from kernel_meta where key = 'slow'").get()).toBeUndefined();
    expect(() => nap(16)).not.toThrow();
  });

  it('L27 §7: a slow statement keeps 200 characters of its text and no value', () => {
    const { monitor } = monitored();
    t.db.conn
      .prepare(`select nap(?), ? as said -- ${'x'.repeat(300)}`)
      .get(20, 'canary-of-a-person');
    const [slow] = monitor.slow();
    expect(slow?.name).toHaveLength(200);
    expect(JSON.stringify([slow, t.sink.records])).not.toContain('canary');
    expect(statementName("select *\n  from t where a = 'it''s mine' and b='x'")).toBe(
      "select * from t where a = '?' and b='?'",
    );
  });
});

describe('samples', () => {
  it('L27 §2: one a second, the last 600, with what the database did in it', () => {
    const { monitor, nap, loop, usage } = monitored();
    monitor.start();
    nap(30);
    t.db.write((tx) => tx.conn.prepare('select nap(?)').get(12));
    Object.assign(loop, { p99Ms: 3.456, maxMs: 40 });
    usage.cpuMicros = 104_200;
    t.clock.advance(1_000);
    expect(monitor.samples()).toEqual([
      {
        at: '2026-01-01T00:00:01.000Z',
        eventLoopP99Ms: 3.46,
        eventLoopMaxMs: 40,
        cpuPct: 10,
        rssBytes: 1_000,
        heapUsedBytes: 500,
        dbWriteMaxMs: 12,
        dbStatementsSlow: 1,
      },
    ]);
    t.clock.advance(PERF_SAMPLES_MAX * 1_000);
    expect(monitor.samples()).toHaveLength(PERF_SAMPLES_MAX);
    expect(monitor.samples()[0]?.at).toBe('2026-01-01T00:00:02.000Z');
    expect(monitor.samples()[0]).toMatchObject({ cpuPct: 0, dbWriteMaxMs: 0, dbStatementsSlow: 0 });
    monitor.stop();
    expect(t.clock.pendingTimers()).toBe(0);
  });

  it('L27 §5.4: speaks when 99 of 100 delays of ten seconds are not under 50 ms', () => {
    const { monitor, events, loop } = monitored();
    monitor.start();
    const seconds = (count: number, worst: number[]) => {
      Object.assign(loop, { worst });
      t.clock.advance(count * 1_000);
    };
    // Five long ones of 500 are the last percent.
    seconds(1, [400, 300, 200, 100, 90]);
    seconds(15, []);
    expect(events).toEqual([]);
    seconds(3, [80, 70]);
    expect(events).toEqual([{ metric: 'event-loop.p99', valueMs: 70, budgetMs: 50 }]);
    seconds(60, [80, 70]);
    expect(events).toHaveLength(1);
  });

  it('L27 §2: a second in which the computer slept is no sample', () => {
    const { monitor } = monitored();
    monitor.start();
    t.clock.sleep(3_600_000);
    expect(monitor.samples()).toEqual([]);
    t.clock.advance(1_000);
    expect(monitor.samples()).toHaveLength(1);
    monitor.stop();
  });

  it('L27 §2: the last 200 slow operations of the three kinds, as the contract has them', () => {
    const { monitor, loop } = monitored();
    monitor.start();
    monitor.call('chat.send', 100);
    monitor.call('reports.costs', 101.234);
    loop.maxMs = 150;
    t.clock.advance(1_000);
    expect(monitor.slow()).toMatchObject([
      { kind: 'rpc', name: 'reports.costs', ms: 101.23 },
      { kind: 'task', name: 'event-loop', ms: 150 },
    ]);
    for (let i = 0; i < 300; i += 1) monitor.call(`a.b${i}`, 200);
    const report = { samples: monitor.samples(), slow: monitor.slow() };
    expect(PerfReportSchema.parse(report).slow).toHaveLength(SLOW_OPERATIONS_MAX);
    expect(report.slow.at(-1)?.name).toBe('a.b299');
    monitor.stop();
  });
});

describe('diagnostics service', () => {
  it('L27 §3: perfLive starts with the newest sample and tells each new one until it is left', async () => {
    const { monitor } = monitored();
    const { services, close } = createDiagnosticsService({
      ...{ clock: t.clock, monitor, changeSeq: () => 7 },
    });
    monitor.start();
    t.clock.advance(2_000);
    const leave = new AbortController();
    const caller = { principal: 'local-desktop' as const, clientId: 'c', signal: leave.signal };
    const live = services.perfLive({}, caller);
    expect(await live.next()).toMatchObject({
      value: { type: 'snapshot', value: { at: '2026-01-01T00:00:02.000Z' } },
    });
    const next = live.next();
    t.clock.advance(1_000);
    expect(await next).toMatchObject({
      value: { type: 'items', items: [{ at: '2026-01-01T00:00:03.000Z' }] },
    });
    const end = live.next();
    leave.abort();
    expect(await end).toMatchObject({ done: true });
    monitor.stop();
    close();
    expect(t.clock.pendingTimers()).toBe(0);
  });

  it('L27 §3: a mark is in the local log and kept for the copy', () => {
    const { monitor } = monitored();
    const { services } = createDiagnosticsService({
      ...{ clock: t.clock, monitor, changeSeq: () => 7 },
    });
    expect(services.mark({ name: 'interactive', atMs: 1_700_000_000_000.5 })).toEqual({
      ...{ value: { ok: true }, changeSeq: 7 },
    });
    expect(monitor.marks()).toEqual([{ name: 'interactive', atMs: 1_700_000_000_000.5 }]);
    expect(t.sink.records.at(-1)).toMatchObject({ msg: 'perf mark', name: 'interactive' });
  });
});
