import { expect, it, onTestFinished } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { createEventCursors, createWorkEvents } from '../../db';
import { automationHarness, HOUR } from './testing';

it('L18 AC 20: events keep one order, and a consumer that stops half way handles each one once', async () => {
  const h = automationHarness(migratedTestDb());
  onTestFinished(async () => {
    await h.down();
    h.close();
  });
  h.clock.set(Date.parse('2026-03-02T00:00:00Z'));
  await h.schedule(h.addAgent(), '0 * * * *');

  const seen: number[] = [];
  let crashAt = 3;
  const consumer = () => {
    const events = createWorkEvents({
      db: h.db,
      clock: h.clock,
      cursors: createEventCursors(h),
      onFeedAppended: () => () => undefined,
      warn: () => undefined,
    });
    events.consume({
      name: 'probe',
      events: ['automation.run_started', 'automation.run_finished'],
      handle(event, tx) {
        // The row stands for what a consumer writes: it commits with the cursor or not at all.
        tx.conn
          .prepare("insert into kernel_meta (key, value, updated_at) values (?, '1', 0)")
          .run(`probe:${String(event.seq)}`);
        if (seen.length + 1 === crashAt) {
          events.stop();
          throw new Error('the Core is gone');
        }
        seen.push(event.seq);
      },
    });
    events.start();
    return events;
  };
  consumer().stop();
  for (let i = 0; i < 4; i += 1) {
    h.clock.advance(HOUR);
    await h.flush();
    await h.end();
  }
  const first = consumer();
  first.stop();
  expect(seen).toHaveLength(2);
  crashAt = 0;
  consumer().stop();
  const all = h.db.conn.prepare('select seq, name from events order by rowid').all() as {
    seq: number;
    name: string;
  }[];
  const seqs = all.map(({ seq }) => seq);
  expect(seqs).toEqual([...new Set(seqs)].sort((a, b) => a - b));
  const wanted = all.filter(({ name }) => /run_(started|finished)$/.test(name));
  expect(wanted).toHaveLength(8);
  expect(seen).toEqual(wanted.map(({ seq }) => seq));
  const kept = "select count(*) from kernel_meta where key like 'probe:%'";
  expect(h.db.conn.prepare(kept).pluck().get()).toBe(8);
});
