import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { firedBy, give, HOUR, optIn, pass, runsHere } from './m10-autonomy-fixture';
import { mirrorPair, said, type LogRow } from './m10-mirror-fixture';

const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
const RUNS = 6;

/** A host that ran its automation some times while this desktop was away. */
async function behind() {
  const h = await pair();
  await optIn(h);
  const { id } = await give(h);
  await h.load(Array.from({ length: RUNS + 2 }, (_, n) => said(`Quiet hour ${String(n)}`)));
  await h.away();
  const over = () => firedBy(h, id).filter(({ run }) => run === 'completed').length;
  for (let known = 0; known < RUNS; known = over()) {
    await pass(h, HOUR, HOUR / 2);
    await h.until(over).toBeGreaterThan(known);
  }
  return { h, id, over };
}

describe.skipIf(process.platform === 'win32')('cuts in a catch-up', () => {
  it('L24b §5.16, R5683: a Core that ends between any two parts of a catch-up goes on there, and nothing comes twice', async () => {
    const { h, id, over } = await behind();
    const { db } = h.t.core;
    const { clock } = h.t;
    const own = { write: db.write.bind(db), monotonic: clock.monotonic.bind(clock) };
    // Time goes by with every look, so each part of the work is a transaction of its own.
    let looks = 0;
    clock.monotonic = () => own.monotonic() + 2 * looks++;
    let left = 0;
    let parts = 0;
    const cut = new Set<string>();
    db.write = (work, later) => {
      // The parts of the job alone, so that the rest of this Core stays in one piece.
      const { stack = '' } = new Error();
      if (!stack.includes('slices.ts')) return own.write(work, later);
      if (left <= 0) {
        const job = /hosts\/(runs\/feed|runs\/pull|ledger)/.exec(stack)?.[1];
        if (job) cut.add(job);
        throw new Error('the Core has ended');
      }
      const result = own.write(work, later);
      left -= 1;
      parts += 1;
      return result;
    };
    const mirrors = () =>
      h.t.db
        .prepare(
          `select s.id, s.mirror_of as host, s.last_seq as last, s.sync_state as state,
           (select count(*) from session_events e where e.session_id = s.id) as events
           from sessions s join conversations c on c.id = s.conversation_id
          where c.automation_id = ?`,
        )
        .all(id) as { id: string; host: string; last: number; state: string; events: number }[];
    const log = (of: typeof h.t.db, session: string) =>
      (
        of
          .prepare(
            'select seq, type, payload from session_events where session_id = ? order by seq',
          )
          .all(session) as LogRow[]
      ).map(({ seq, type }) => `${String(seq)} ${type}`);
    const done = () =>
      runsHere(h, id).filter(({ status, run }) => status === 'success' && run === 'completed')
        .length;

    h.p.server.link.restore();
    let ends = 0;
    for (; done() < over() && ends < 60; ends += 1) {
      left = 3;
      const before = parts;
      await h.t.client.hosts.connect({ id: h.p.id }).catch(() => undefined);
      await h.until(() => left === 0 || done() === over()).toBe(true);
      // What is there is a beginning of the log, and the mirror knows how far it goes.
      for (const one of mirrors()) {
        const there = log(h.host, one.host);
        expect(log(h.t.db, one.id)).toEqual(
          there.filter((line) => Number(line.split(' ')[0]) <= one.last),
        );
      }
      expect(parts).toBeGreaterThan(before);
    }
    left = Infinity;
    await h.back();
    await h.until(done).toBe(over());
    await h.until(() => mirrors().every(({ state }) => state === 'live')).toBe(true);
    // The headers, the logs and the ledger were each cut. How often depends on what comes together.
    expect([...cut].sort()).toEqual(['ledger', 'runs/feed', 'runs/pull']);

    expect(mirrors()).toHaveLength(over());
    for (const one of mirrors()) expect(log(h.t.db, one.id)).toEqual(log(h.host, one.host));
    expect(runsHere(h, id).map((run) => run['run_id'])).toEqual(
      firedBy(h, id).map((run) => run['run_id']),
    );
    const spent = 'select id from usage_events where run_id is not null order by id';
    const ids = (of: typeof h.t.db) => of.prepare(spent).pluck().all();
    expect(ids(h.t.db)).toEqual(ids(h.host));
  }, 120_000);

  it('L24b §5.16, R5683: a log that is broken is cut, and the ones that were read with it are whole', async () => {
    const { h, id, over } = await behind();
    const broken = firedBy(h, id)[2]?.['run_id'];
    h.host
      .prepare("delete from session_events where run_id = ? and type = 'message.created'")
      .run(broken);
    await h.back();
    const states = () =>
      h.t.db
        .prepare(
          `select r.id, s.sync_state as state from runs r join sessions s on s.id = r.session_id
          where s.host_id = ? order by r.id`,
        )
        .all(h.p.id) as { id: string; state: string }[];
    await h
      .until(() => states().some(({ state }) => state === 'behind') || states().length < over())
      .toBe(false);
    expect(
      states()
        .filter(({ state }) => state === 'detached')
        .map((one) => one.id),
    ).toEqual([broken]);
    const whole = runsHere(h, id).filter(({ run }) => run === 'completed');
    expect(whole).toHaveLength(over() - 1);
  }, 60_000);
});
