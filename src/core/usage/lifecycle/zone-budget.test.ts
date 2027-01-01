import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { instantsOf } from '../local-period';
import { createSpend } from '../spend';
import { flatRule, usageEvent, usageHarness, type UsageHarness } from '../testing';
import { createToday } from '../today';
import { createUsageLifecycle } from './index';
import { MOVE_BATCH } from './zone-move';

/** What budgets and `usage.today` read while a zone change moves the rows (L21 §5.6, R4665). */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** 1 July 03:00 UTC is 30 June 20:00 in Los Angeles: another day and another month. */
const NOW = Date.UTC(2026, 6, 1, 3);
const LA = 'America/Los_Angeles';
const MODEL = 'prv_01JT0000000000000000000PA1:model-a';
const AGENT = 'agt_01JT0000000000000000000AG1';
const SPENT = 3_000_000;

let h: UsageHarness;
let stop: () => void = () => undefined;
let timezone = 'UTC';

function boot() {
  const life = createUsageLifecycle({ ...h, timezone: () => timezone, retentionDays: () => 400 });
  stop = () => life.stop();
  return life;
}

/** Older calls that fill three batches, then the three calls of this evening. */
beforeEach(() => {
  timezone = 'UTC';
  h = usageHarness({ start: NOW, timezone });
  h.prices.add(MODEL, flatRule(1_000_000, 1_000_000));
  h.db.write((tx) => {
    for (let i = MOVE_BATCH * 3; i > 0; i -= 1) {
      const at = NOW - 40 * DAY - i * 60_000;
      h.ledger.record(usageEvent({ at, startedAt: at - 1 }), tx);
    }
    for (const hoursAgo of [2.5, 1.5, 0.5]) {
      const at = NOW - hoursAgo * HOUR;
      const usage = { inputTokens: 1_000_000, outputTokens: 0 };
      const attribution = { agentId: AGENT } as const;
      h.ledger.record(usageEvent({ at, startedAt: at - 1, attribution, usage }), tx);
    }
  });
  const life = boot();
  life.start();
  h.clock.advance(0);
  life.stop();
});
afterEach(() => {
  stop();
  h.close();
});

function setZone(zone: string) {
  timezone = zone;
  h.setTimezone(zone);
}

/** What a run that starts now is checked against, and what the status bar shows. */
function reads() {
  const spend = createSpend({ db: h.db });
  const today = createToday({ db: h.db, clock: h.clock, timezone: () => timezone }).today();
  return [
    spend.spend({ scope: 'agent-day', agentId: AGENT, day: '2026-06-30', zone: LA }).billedMicro,
    spend.spend({ scope: 'workspace-month', month: '2026-06', zone: LA }).billedMicro,
    today.billedMicro,
    today.requests,
  ];
}
const RIGHT = [SPENT, SPENT, SPENT, 3];

/** Calls `seen` after every batch. */
function eachBatch(seen: () => void) {
  const setTimer = h.clock.setTimer.bind(h.clock);
  h.clock.setTimer = (ms, fn) =>
    setTimer(ms, () => {
      fn();
      if (ms === 0) seen();
    });
}

describe('a zone change that moves the rows', () => {
  it('never lets the budget of the day or of the month, or today, read less than was spent', () => {
    setZone(LA);
    // Nothing compared the zones yet.
    expect(reads()).toEqual(RIGHT);
    const seen: unknown[] = [];
    eachBatch(() => seen.push(reads()));
    boot().start();
    expect(reads()).toEqual(RIGHT);
    h.clock.advance(0);
    expect(seen.length).toBeGreaterThan(3);
    expect(seen).toEqual(seen.map(() => RIGHT));
    expect(reads()).toEqual(RIGHT);
  });

  it('nor when the Core stops half way, and after it starts again', () => {
    setZone(LA);
    let life = boot();
    let batches = 0;
    eachBatch(() => {
      batches += 1;
      if (batches === 1) life.stop();
    });
    life.start();
    h.clock.advance(0);
    expect(batches).toBe(1);
    expect(h.db.conn.prepare('select target_zone from usage_projection_state').pluck().get()).toBe(
      LA,
    );
    expect(reads()).toEqual(RIGHT);
    life = boot();
    life.start();
    expect(reads()).toEqual(RIGHT);
    h.clock.advance(0);
    expect(batches).toBeGreaterThan(3);
    expect(reads()).toEqual(RIGHT);
  });

  it('counts a call that ends during the move', () => {
    setZone(LA);
    boot().start();
    h.ledger.record(
      usageEvent({
        at: NOW - 1,
        startedAt: NOW - 2,
        attribution: { agentId: AGENT },
        usage: { inputTokens: 1_000_000, outputTokens: 0 },
      }),
    );
    expect(reads()).toEqual([SPENT + 1_000_000, SPENT + 1_000_000, SPENT + 1_000_000, 4]);
  });
});

describe('the instants of a local period', () => {
  const iso = (period: string, zone: string) => {
    const { from, to } = instantsOf(period, zone);
    return [new Date(from).toISOString(), new Date(to).toISOString()];
  };
  it.each([
    ['2026-06-14', LA, '2026-06-14T07:00:00.000Z', '2026-06-15T07:00:00.000Z'],
    ['2026-06', 'UTC', '2026-06-01T00:00:00.000Z', '2026-07-01T00:00:00.000Z'],
    // The clock goes back: 25 hours.
    ['2026-11-01', 'America/New_York', '2026-11-01T04:00:00.000Z', '2026-11-02T05:00:00.000Z'],
    // The day starts at 01:00.
    ['2026-04-24', 'Africa/Cairo', '2026-04-23T22:00:00.000Z', '2026-04-24T21:00:00.000Z'],
    ['2026-12', 'Pacific/Kiritimati', '2026-11-30T10:00:00.000Z', '2026-12-31T10:00:00.000Z'],
    ['2026-01-10', 'Pacific/Chatham', '2026-01-09T10:15:00.000Z', '2026-01-10T10:15:00.000Z'],
  ])('%s in %s', (period, zone, from, to) => {
    expect(iso(period, zone)).toEqual([from, to]);
  });
});
