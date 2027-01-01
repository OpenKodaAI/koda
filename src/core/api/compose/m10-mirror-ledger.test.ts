import { describe, expect, it, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { mirrorPair, said } from './m10-mirror-fixture';

/** What an agent on a host used, in the ledger of the desktop (L21 §5.12, L24b §5.16). */

const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
type Pair = Awaited<ReturnType<typeof pair>>;

const FACTS = `select id, run_id, model_id, input_tokens, output_tokens, cost_micro, cost_source
   from usage_events where run_id is not null order by id`;
const ledger = (db: Pair['t']['db']) => db.prepare(FACTS).all() as Record<string, unknown>[];
const sums = (db: Pair['t']['db']) => ({
  rows: db
    .prepare(
      'select count(*) as n, sum(cost_micro) as cost, sum(tokens_total) as t from usage_events',
    )
    .get(),
  hours: db
    .prepare(
      'select sum("rows") as n, sum(billed_micro) as cost, sum(tokens_total) as t from usage_hourly',
    )
    .get(),
});

describe.skipIf(process.platform === 'win32')('the ledger of a host', { timeout: 60_000 }, () => {
  it('L24b AC 29: every row arrives with its id and counts once, also from an old cursor', async () => {
    const h = await pair();
    h.price(3_000_000, 15_000_000);
    await h.load([
      said('One', { usage: { input: 9_000, output: 4_000 } }),
      said('Two', { usage: { input: 7_000, output: 2_000 } }),
    ]);
    const conversationId = await h.talk();
    await h.ask(conversationId, 'First');
    await h.ask(conversationId, 'Second');
    const there = ledger(h.host);
    expect(there).toHaveLength(2);
    expect(there.every(({ cost_micro }) => Number(cost_micro) > 0)).toBe(true);
    expect(ledger(h.t.db)).toEqual(there);
    expect(
      h.t.db
        .prepare('select distinct origin, host_id from usage_events where run_id is not null')
        .all(),
    ).toEqual([{ origin: 'host', host_id: h.p.id }]);
    const before = sums(h.t.db);
    const cursor = () => h.p.cores().sync.get(h.p.id).usage_cursor;
    expect(cursor()).toContain(there[1]?.['id'] ?? '');

    for (const old of [null, `1.${String(there[0]?.['id'])}`, '9.use_gone']) {
      await h.away();
      h.t.core.db.write((tx) => h.p.cores().sync.set(tx, h.p.id, { usage_cursor: old }));
      await h.back();
      expect(cursor()).toContain(there[1]?.['id'] ?? '');
      expect(sums(h.t.db)).toEqual(before);
    }
  });

  it('has the money of a run before its end', async () => {
    const h = await pair();
    h.price(3_000_000, 15_000_000);
    await h.load([said('One', { usage: { input: 9_000, output: 4_000 } })]);
    const conversationId = await h.talk();
    const { db } = h.t.core;
    const write = db.write.bind(db);
    const over = db.conn.prepare("select count(*) from runs where status = 'completed'").pluck();
    let late = 0;
    vi.spyOn(db, 'write').mockImplementation(((fn: never) => {
      const value: unknown = write(fn);
      if (over.get() === 1 && ledger(h.t.db).length === 0) late += 1;
      return value;
    }) as typeof db.write);
    await h.ask(conversationId, 'First');
    expect(late).toBe(0);
    expect(ledger(h.t.db)).toHaveLength(1);
  });
});
