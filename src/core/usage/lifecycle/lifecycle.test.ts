import { afterEach, describe, expect, it } from 'vitest';
import type { Clock } from '../../kernel';
import { flatRule, usageEvent, usageHarness, type UsageHarness } from '../testing';
import { FIRST_NIGHTLY_MS, ZONE_CHECK_MS, createUsageLifecycle } from './index';
import { MOVE_BATCH } from './zone-move';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const START = Date.UTC(2026, 5, 15, 12);
const MODEL = 'prv_01JT0000000000000000000PA1:model-a';

let h: UsageHarness;
let stop: () => void = () => undefined;
let timezone = 'UTC';
let retentionDays = 400;

function setup(zone = 'UTC') {
  timezone = zone;
  retentionDays = 400;
  h = usageHarness({ start: START, timezone: zone });
  h.prices.add(MODEL, flatRule(1_000_000, 1_000_000));
}
function lifecycle() {
  const life = createUsageLifecycle({
    ...h,
    timezone: () => timezone,
    retentionDays: () => retentionDays,
  });
  stop = () => life.stop();
  return life;
}
function setZone(zone: string) {
  timezone = zone;
  h.setTimezone(zone);
}
afterEach(() => {
  stop();
  h.close();
});

const all = (sql: string) => h.db.conn.prepare(sql).all();
const one = (sql: string) => h.db.conn.prepare(sql).pluck().get();
const state = () =>
  all('select zone, target_zone, cursor, frozen_before from usage_projection_state');
const HOURLY = `select local_bucket, provider_label, model_id, source, "rows", requests, input_tokens,
  output_tokens, tokens_total, billed_micro, equivalent_micro, local_weekday
  from usage_hourly order by 1, 3, 4`;
const RAW = `select local_bucket, provider_label, model_id, source, count(*) as "rows",
  sum(coalesce(calls, 1)) as requests, sum(input_tokens) as input_tokens,
  sum(output_tokens) as output_tokens, sum(tokens_total) as tokens_total,
  ifnull(sum(billed_micro), 0) as billed_micro, ifnull(sum(equivalent_micro), 0) as equivalent_micro,
  local_weekday from (select * from usage_events order by rowid desc)
  group by local_bucket, model_id, source order by 1, 3, 4`;
const totals = () =>
  all(`select sum("rows") as n, sum(tokens_total) as tokens, sum(billed_micro) as billed,
    sum(equivalent_micro) as equivalent from usage_hourly`);

/** `count` calls, one every `every` ms, the last one at `end`. */
function record(count: number, every: number, end = START - 1_000) {
  h.db.write((tx) => {
    for (let i = count - 1; i >= 0; i -= 1) {
      const at = end - i * every;
      h.ledger.record(
        usageEvent({
          at,
          startedAt: at - 500,
          source: i % 3 === 0 ? 'subscription' : 'api',
          usage: { inputTokens: 100 + i, outputTokens: 10 },
        }),
        tx,
      );
    }
  });
}

describe('the zone of the projection', () => {
  it('starts in the zone of an empty ledger without moving a row', () => {
    setup('Europe/Lisbon');
    const life = lifecycle();
    expect(life.bounds()).toEqual({ zone: 'Europe/Lisbon', frozenBefore: null });
    life.start();
    expect(state()).toEqual([
      { zone: 'Europe/Lisbon', target_zone: null, cursor: null, frozen_before: null },
    ]);
  });

  it('L21 AC 15: a new time zone moves every row to its new hour and changes no total', () => {
    setup('UTC');
    record(MOVE_BATCH * 2 + 50, 20 * 60_000);
    const life = lifecycle();
    life.start();
    h.clock.advance(0);
    const before = totals();
    // The first hours of a UTC day belong to the day before in New York.
    expect(one("select count(*) from usage_events where local_bucket like '2026-06-15T%'")).toBe(
      36,
    );
    setZone('America/New_York');
    life.compareZone();
    h.clock.advance(0);
    expect(one("select count(*) from usage_events where local_bucket like '2026-06-15T%'")).toBe(
      24,
    );
    expect(all(HOURLY)).toEqual(all(RAW));
    expect(totals()).toEqual(before);
    expect(state()).toEqual([
      { zone: 'America/New_York', target_zone: null, cursor: null, frozen_before: null },
    ]);
  });

  it('L21 AC 15: the projection equals the ledger after every batch, and a restart goes on', () => {
    setup('UTC');
    record(MOVE_BATCH * 2 + 50, 20 * 60_000);
    let life = lifecycle();
    life.start();
    h.clock.advance(0);
    life.stop();
    setZone('Asia/Kolkata');
    // One turn moves one batch. The Core stops after the first one.
    const cursors: unknown[] = [];
    const setTimer = h.clock.setTimer.bind(h.clock);
    h.clock.setTimer = (ms, fn) =>
      setTimer(ms, () => {
        fn();
        if (ms !== 0) return;
        cursors.push(one('select cursor from usage_projection_state'));
        expect(all(HOURLY)).toEqual(all(RAW));
        if (cursors.length === 1) life.stop();
      });
    life = lifecycle();
    life.start();
    h.clock.advance(0);
    expect(cursors).toHaveLength(1);
    expect(state()).toMatchObject([{ target_zone: 'Asia/Kolkata', cursor: cursors[0] }]);
    // A call of the meantime is already in the new zone.
    h.ledger.record(usageEvent({ at: START, startedAt: START - 1 }));
    life = lifecycle();
    life.start();
    h.clock.advance(0);
    expect(cursors.length).toBeGreaterThan(2);
    expect(all(HOURLY)).toEqual(all(RAW));
    expect(state()).toMatchObject([{ zone: 'Asia/Kolkata', target_zone: null, cursor: null }]);
    expect(one("select count(*) from usage_events where local_bucket = '2026-06-15T17'")).toBe(3);
  });

  it('R4673: asks the machine for its zone again once a minute, and at once when compared', () => {
    setup();
    // As the runtime does it: the zone stays the first one until it is told to look again.
    let known = 'UTC';
    let machine = 'UTC';
    let asked = 0;
    const clock: Clock = {
      now: () => h.clock.now(),
      monotonic: () => h.clock.monotonic(),
      setTimer: (ms, fn) => h.clock.setTimer(ms, fn),
      zone: () => known,
      refreshZone() {
        asked += 1;
        known = machine;
      },
    };
    const life = createUsageLifecycle({
      ...h,
      clock,
      timezone: () => 'auto',
      retentionDays: () => 400,
    });
    stop = () => life.stop();
    life.start();
    machine = 'Asia/Tokyo';
    expect(life.bounds().zone).toBe('UTC');
    h.clock.advance(ZONE_CHECK_MS);
    expect(life.bounds().zone).toBe('Asia/Tokyo');
    machine = 'Europe/Lisbon';
    life.compareZone();
    expect(life.bounds().zone).toBe('Europe/Lisbon');
    for (let i = 0; i < 10; i += 1) life.bounds();
    expect(asked).toBe(3);
  });

  it('R4402: finds the zone of a machine that moved, also while Koda was closed', () => {
    setup('auto');
    record(3, HOUR);
    let life = lifecycle();
    life.start();
    h.clock.advance(0);
    h.clock.setZone('Asia/Tokyo');
    h.clock.advance(ZONE_CHECK_MS);
    expect(state()).toMatchObject([{ zone: 'Asia/Tokyo', target_zone: null }]);
    life.stop();
    h.clock.setZone('America/Lima');
    life = lifecycle();
    expect(life.bounds().zone).toBe('America/Lima');
    life.start();
    h.clock.advance(0);
    expect(state()).toMatchObject([{ zone: 'America/Lima', target_zone: null }]);
    expect(all('select distinct local_bucket from usage_events order by 1')).toEqual([
      { local_bucket: '2026-06-15T04' },
      { local_bucket: '2026-06-15T05' },
      { local_bucket: '2026-06-15T06' },
    ]);
  });

  it('goes back when the zone changes again in the middle of a move', () => {
    setup('UTC');
    record(MOVE_BATCH + 20, 10 * 60_000);
    const life = lifecycle();
    life.start();
    h.clock.advance(0);
    const before = all(HOURLY);
    setZone('Asia/Tokyo');
    life.compareZone();
    h.db.conn
      .prepare('update usage_projection_state set cursor = (select min(id) from usage_events)')
      .run();
    h.ledger.record(
      usageEvent({ at: START, startedAt: START - 1, idempotencyKey: 'run_t:1:0:a:0' }),
    );
    setZone('UTC');
    life.compareZone();
    expect(state()).toMatchObject([{ zone: null, target_zone: 'UTC', cursor: null }]);
    h.clock.advance(0);
    expect(state()).toMatchObject([{ zone: 'UTC', target_zone: null }]);
    expect(all(HOURLY)).toEqual(all(RAW));
    expect(all(HOURLY).slice(0, before.length - 1)).toEqual(before.slice(0, -1));
  });
});

describe('retention and the nightly check', () => {
  it('L21 AC 31: deletes raw rows by whole buckets and keeps their hours, frozen', () => {
    setup('UTC');
    retentionDays = 90;
    record(3, HOUR);
    const life = lifecycle();
    life.start();
    h.clock.advance(120 * DAY - FIRST_NIGHTLY_MS);
    // Two calls inside the period of retention, the first one in its first complete hour.
    const now = h.clock.now();
    record(2, 60 * DAY, now - 1_000);
    const day1 = () => all("select * from usage_hourly where local_bucket like '2026-06-15T%'");
    const before = { day1: day1(), totals: totals() };
    expect(before.day1).toHaveLength(3);
    h.clock.advance(FIRST_NIGHTLY_MS + DAY);
    expect(one("select count(*) from usage_events where local_bucket like '2026-06-15T%'")).toBe(0);
    expect(one('select count(*) from usage_events')).toBe(2);
    const { frozenBefore } = life.bounds();
    expect(frozenBefore).not.toBeNull();
    expect((frozenBefore ?? '') > '2026-06-15T11').toBe(true);
    expect(day1()).toEqual(before.day1);
    expect(h.sink.records.some((line) => line.msg === 'usage projection repaired')).toBe(false);

    setZone('Asia/Tokyo');
    life.compareZone();
    h.clock.advance(DAY);
    expect(day1()).toEqual(before.day1);
    expect(totals()).toEqual(before.totals);
    expect(all('select distinct local_bucket from usage_events order by 1')).toEqual(
      [now - 60 * DAY, now].map((at) => ({
        local_bucket: new Date(at - 1_000 + 9 * HOUR).toISOString().slice(0, 13),
      })),
    );
  });

  it('R4403: a longer retention does not move the bound back, and no row enters a frozen hour', () => {
    setup('UTC');
    retentionDays = 90;
    record(1, 1);
    const life = lifecycle();
    life.start();
    h.clock.advance(90 * DAY);
    record(1, 1, START + 2 * HOUR);
    h.clock.advance(DAY + HOUR);
    const bound = life.bounds().frozenBefore;
    retentionDays = 400;
    h.clock.advance(3 * DAY);
    expect(life.bounds().frozenBefore).toBe(bound);
    const kept = all('select id, local_bucket from usage_events');
    setZone('America/Los_Angeles');
    life.compareZone();
    h.clock.advance(0);
    for (const row of all('select local_bucket from usage_events') as { local_bucket: string }[])
      expect(row.local_bucket >= (bound ?? '')).toBe(true);
    expect(kept.length).toBe(one('select count(*) from usage_events'));
  });

  it('invariant 6: repairs an hour that differs from the ledger and says so once', () => {
    setup('UTC');
    record(30, HOUR);
    const life = lifecycle();
    life.start();
    const before = all(HOURLY);
    h.db.conn
      .prepare(
        "update usage_hourly set billed_micro = billed_micro + 5 where local_bucket like '%T03'",
      )
      .run();
    h.db.conn.prepare("delete from usage_hourly where local_bucket like '2026-06-14T1%'").run();
    h.clock.advance(FIRST_NIGHTLY_MS);
    expect(all(HOURLY)).toEqual(before);
    expect(h.sink.records.filter((line) => line.msg === 'usage projection repaired')).toHaveLength(
      1,
    );
  });

  it('keeps raw rows whose frozen hour is not in the projection', () => {
    setup('UTC');
    retentionDays = 90;
    record(2, HOUR);
    const life = lifecycle();
    life.start();
    h.db.conn
      .prepare(
        "insert or replace into usage_projection_state (id, zone, frozen_before) values (1, 'UTC', '2026-06-15T11')",
      )
      .run();
    h.db.conn.prepare("delete from usage_hourly where local_bucket = '2026-06-15T10'").run();
    h.clock.advance(100 * DAY);
    expect(all('select local_bucket from usage_events')).toEqual([
      { local_bucket: '2026-06-15T10' },
    ]);
  });

  it('L21 §2.2: forgets the counters of a thread after seven days without a report', () => {
    setup('UTC');
    const add = h.db.conn.prepare('insert into usage_cumulative values (?, ?, ?, ?, ?)');
    add.run('codex', 'old', 'm', '{}', START - 8 * DAY);
    add.run('codex', 'new', 'm', '{}', START - 6 * DAY);
    lifecycle().start();
    h.clock.advance(FIRST_NIGHTLY_MS);
    expect(all('select thread_ref from usage_cumulative')).toEqual([{ thread_ref: 'new' }]);
  });

  it('goes on after a batch that failed', () => {
    setup('UTC');
    record(3, HOUR);
    const life = lifecycle();
    life.start();
    h.clock.advance(0);
    h.db.conn.exec(`create trigger refuse before update of local_bucket on usage_events
      begin select raise(abort, 'refused'); end`);
    setZone('Asia/Tokyo');
    life.compareZone();
    h.clock.advance(0);
    expect(all(HOURLY)).toEqual(all(RAW));
    h.db.conn.exec('drop trigger refuse');
    h.clock.advance(ZONE_CHECK_MS);
    expect(state()).toMatchObject([{ zone: 'Asia/Tokyo', target_zone: null }]);
    expect(all(HOURLY)).toEqual(all(RAW));
  });
});
