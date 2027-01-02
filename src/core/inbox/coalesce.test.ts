import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import type { InboxService, NewInboxItem } from './ports';
import { INBOX_RETENTION, pruneInbox } from './retention';
import { createInbox } from './service';

const DAY = 86_400_000;
const LINK = 'tsl_00000000000000000000000001';
const AUT = 'aut_00000000000000000000000001';
let t: MigratedTestDb;
let inbox: InboxService;
let seq = 0;

beforeEach(() => {
  t = migratedTestDb();
  inbox = createInbox({ ...t, bus: { emit: () => {} } });
  inbox.start();
});
afterEach(() => {
  inbox.stop();
  t.close();
});

const add = (item: Partial<NewInboxItem>) =>
  inbox.add({
    kind: 'finished',
    titleKey: 'inbox.run_finished',
    href: '/inbox',
    eventSeq: (seq += 1),
    ...item,
  }).id;
const ids = () => inbox.list({ filter: 'all', showRead: true }).items.map((item) => item.id);

describe('coalescing (L25 §5.5)', () => {
  it('the newest occurrence says what the item is about', () => {
    const id = add({
      kind: 'failed',
      titleKey: 'inbox.task_source_stopped',
      titleParams: { source: 'Linear', scope: 'Web' },
      coalesceKey: `task-source:${LINK}`,
      href: '/settings/tasks',
    });
    add({
      kind: 'notice',
      titleKey: 'inbox.task_source_removed',
      titleParams: { source: 'Linear', scope: 'Web', count: 3 },
      coalesceKey: `task-source:${LINK}`,
      href: '/settings/tasks',
    });
    expect(inbox.list({ filter: 'all', showRead: true }).items).toMatchObject([
      {
        id,
        kind: 'notice',
        count: 2,
        title: {
          key: 'inbox.task_source_removed',
          params: { source: 'Linear', scope: 'Web', count: 3 },
        },
      },
    ]);
  });

  it('it opens the newest result of an automation', () => {
    for (const run of ['arn_1', 'arn_2'])
      add({
        kind: 'automation',
        titleKey: 'inbox.automation_result',
        titleParams: { automation: 'Digest' },
        bodyText: run,
        coalesceKey: `automation-result:${AUT}`,
        href: `/automations/${AUT}?run=${run}`,
      });
    expect(inbox.list({ filter: 'finished', showRead: true }).items).toMatchObject([
      { count: 2, href: `/automations/${AUT}?run=arn_2`, body: { raw: 'arn_2' } },
    ]);
  });
});

describe('retention (L25 §2.2)', () => {
  const prune = () => t.db.write((tx) => pruneInbox(tx, t.clock.now()));

  it('read items go after 7 days and unread ones after 90', () => {
    const read = add({});
    const unread = add({});
    inbox.markRead([read], true);
    t.clock.advance(7 * DAY - 1);
    expect(prune()).toBe(0);
    t.clock.advance(1);
    expect(prune()).toBe(1);
    expect(ids()).toEqual([unread]);
    t.clock.advance(83 * DAY);
    expect(prune()).toBe(1);
    expect(ids()).toEqual([]);
  });

  it('L25 AC 45: Clear takes the read items of its filter, and none that still waits', () => {
    const news = add({});
    const other = add({ kind: 'mention' });
    const held = add({ kind: 'failed', needsYouKey: 'run:run_1' });
    const unread = add({});
    t.db.write((tx) =>
      tx.conn
        .prepare(
          `insert into needs_you (key, reason, title_key, title_params, href, pending_since)
           values ('run:run_1', 'credentials', 'inbox.run_held', '{}', '/inbox', 0)`,
        )
        .run(),
    );
    inbox.markRead([news, other, held], true);
    inbox.clear('finished');
    expect(ids().sort()).toEqual([other, held, unread].sort());
    inbox.clear('all');
    expect(ids().sort()).toEqual([held, unread].sort());
    // It is not read and unread again: what was cleared cannot come back.
    inbox.markRead([news], false);
    expect(ids()).not.toContain(news);
  });

  it('a settled item goes after a day, and the 50 newest read ones stay', () => {
    const settled = add({ kind: 'failed', needsYouKey: 'run:run_9' });
    t.db.write((tx) => inbox.resolve({ needsYouKey: 'run:run_9' }, 'closed', tx));
    expect(ids()).not.toContain(settled);
    const read: string[] = [];
    for (let n = 0; n < INBOX_RETENTION.readRows + 3; n += 1) {
      t.clock.advance(1);
      read.push(add({}));
    }
    inbox.markRead(read, true);
    expect(prune()).toBe(3);
    const kept = t.db.conn.prepare('select id from inbox_items').pluck().all();
    expect(kept).toHaveLength(INBOX_RETENTION.readRows + 1);
    for (const old of read.slice(0, 3)) expect(kept).not.toContain(old);
    t.clock.advance(DAY);
    expect(prune()).toBe(1);
    expect(t.db.conn.prepare('select 1 from inbox_items where id = ?').get(settled)).toBe(
      undefined,
    );
  });

  it('keeps the question that still waits and the item that was put off', () => {
    const waiting = add({ kind: 'decision', needsYouKey: 'run:run_1' });
    const settled = add({ kind: 'decision', needsYouKey: 'run:run_2' });
    const later = add({});
    t.db.write((tx) =>
      tx.conn
        .prepare(
          `insert into needs_you (key, reason, title_key, title_params, href, pending_since)
           values ('run:run_1', 'approval', 'inbox.form', '{}', '/inbox', 0)`,
        )
        .run(),
    );
    t.clock.advance(100 * DAY);
    inbox.snooze(later, new Date(t.clock.now() + DAY).toISOString());
    expect(prune()).toBe(1);
    expect(t.db.conn.prepare('select id from inbox_items order by id').pluck().all()).toEqual(
      [waiting, later].sort(),
    );
    expect(ids()).not.toContain(settled);
  });

  it('R4742: an item without a key goes by age and by number while a question waits', () => {
    const read = add({});
    add({});
    const waiting = add({ kind: 'decision', needsYouKey: 'run:run_1' });
    inbox.markRead([read], true);
    t.db.write((tx) =>
      tx.conn
        .prepare(
          `insert into needs_you (key, reason, title_key, title_params, href, pending_since)
           values ('run:run_1', 'approval', 'inbox.form', '{}', '/inbox', 0)`,
        )
        .run(),
    );
    t.clock.advance(100 * DAY);
    expect(prune()).toBe(2);
    expect(ids()).toEqual([waiting]);

    const insert = t.db.conn.prepare(
      `insert into inbox_items (id, kind, title_key, href, event_seq, at, read_at, created_at)
       values (?, 'finished', 'inbox.run_finished', '/inbox', 0, ?, null, 0)`,
    );
    const now = t.clock.now();
    t.db.write(() => {
      for (let n = 0; n < INBOX_RETENTION.maxRows; n += 1)
        insert.run(`inb_${String(n).padStart(26, '0')}`, now);
    });
    expect(prune()).toBe(1);
  });

  it('R4742: a review that no needs-you row stands for stays while it is unread', () => {
    const review = add({ kind: 'review', needsYouKey: 'mcp-review:github' });
    t.clock.advance(100 * DAY);
    expect(prune()).toBe(0);
    t.db.write((tx) => inbox.resolve({ needsYouKey: 'mcp-review:github' }, 'closed', tx));
    t.clock.advance(31 * DAY);
    expect(prune()).toBe(1);
    expect(ids()).not.toContain(review);
  });

  it('keeps at most 5,000: the oldest read ones go first', () => {
    const insert = t.db.conn.prepare(
      `insert into inbox_items (id, kind, title_key, href, event_seq, at, read_at, created_at)
       values (?, 'finished', 'inbox.run_finished', '/inbox', 0, ?, ?, 0)`,
    );
    const now = t.clock.now();
    t.db.write(() => {
      for (let n = 0; n < INBOX_RETENTION.maxRows + 2; n += 1)
        insert.run(
          `inb_${String(n).padStart(26, '0')}`,
          now - 10_000 + n,
          n === 2 || n === 3 ? now : null,
        );
    });
    expect(prune()).toBe(2);
    const left = t.db.conn.prepare('select id from inbox_items order by id limit 3').pluck().all();
    expect(left).toEqual([0, 1, 4].map((n) => `inb_${String(n).padStart(26, '0')}`));
  });
});
