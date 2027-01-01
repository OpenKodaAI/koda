import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { InboxItemSchema, type InboxItem } from '@koda/contracts/entities/inbox';
import { INBOX_SNOOZE } from '@koda/contracts/rpc/search';
import { fullDisk, migratedTestDb, type MigratedTestDb } from '../db/testing';
import type { InboxService, NewInboxItem } from './ports';
import type { ApprovalLookup } from './rows';
import { createInbox } from './service';

const MIN = 60_000;
const HOUR = 60 * MIN;

let t: MigratedTestDb;
let inbox: InboxService;
let emitted: { name: string; payload: unknown }[];

beforeEach(() => {
  t = migratedTestDb();
  emitted = [];
  inbox = createInbox({ ...t, bus: { emit: (name, payload) => emitted.push({ name, payload }) } });
  inbox.start();
});
afterEach(() => {
  inbox.stop();
  t.close();
});

let seq = 0;
function add(kind: NewInboxItem['kind'], extra: Partial<NewInboxItem> = {}): string {
  seq += 1;
  t.clock.advance(1000);
  return inbox.add({ kind, titleKey: `inbox.${kind}`, href: '/inbox', eventSeq: seq, ...extra }).id;
}

const ids = (items: InboxItem[]) => items.map((item) => item.id);
const all = (filter: Parameters<InboxService['list']>[0]['filter'] = 'all') =>
  inbox.list({ filter }).items;

/** The renderer's `unreadCounts` (features/inbox/inbox-logic.ts), restated for AC 10. */
function rendererUnreadCounts(
  items: readonly { id: string; kind: string; read: boolean }[],
  snoozed: readonly string[],
) {
  const kinds: Record<string, readonly string[]> = {
    'needs-you': ['decision', 'review'],
    mentions: ['mention'],
    finished: ['finished', 'automation'],
    failed: ['failed'],
  };
  const counts = { all: 0, 'needs-you': 0, mentions: 0, finished: 0, failed: 0 };
  for (const item of items) {
    if (item.read || snoozed.includes(item.id)) continue;
    counts.all += 1;
    for (const [filter, list] of Object.entries(kinds)) {
      if (list.includes(item.kind)) counts[filter as keyof typeof counts] += 1;
    }
  }
  return counts;
}

describe('what an item says about its decision (L25 §5.2.1, §9)', () => {
  const APPROVAL = 'apr_00000000000000000000000001';
  const RUN = 'run_00000000000000000000000001';
  const decision = () => all()[0]?.decision;

  it('gives the ids that its actions take', () => {
    add('failed', {
      variant: 'run-failed',
      runId: RUN,
      messageId: 'msg_00000000000000000000000001',
      approvalId: APPROVAL,
      taskId: 'tsk_00000000000000000000000001',
    });
    expect(all()[0]).toMatchObject({
      runId: RUN,
      messageId: 'msg_00000000000000000000000001',
      approvalId: APPROVAL,
      taskId: 'tsk_00000000000000000000000001',
    });
    expect(decision()).toBeUndefined();
    expect(inbox.latest(1)[0]).toEqual(all()[0]);
  });

  it('offers the options of the approval until it is settled without an answer', () => {
    const approval: ReturnType<ApprovalLookup> = {
      state: 'pending',
      options: ['continue', 'stop'],
    };
    inbox.attachNeedsYou((id) => (id === APPROVAL ? approval : undefined));
    add('decision', { approvalId: APPROVAL });
    expect(decision()).toEqual({ approvalId: APPROVAL, options: ['continue', 'stop'] });
    approval.state = 'expired';
    expect(decision()).toBeUndefined();
    approval.state = 'answered';
    t.db.write((tx) => inbox.resolve({ approvalId: APPROVAL }, 'stop', tx));
    expect(decision()).toEqual({
      approvalId: APPROVAL,
      options: ['continue', 'stop'],
      resolvedOptionId: 'stop',
    });
  });

  it('has none for an approval that cannot be read, and the list still comes', () => {
    inbox.attachNeedsYou(() => {
      throw new Error('a row that is no approval');
    });
    add('decision', { approvalId: APPROVAL });
    expect(decision()).toBeUndefined();
  });

  it('has none for a form or for an approval that is gone', () => {
    inbox.attachNeedsYou(() => undefined);
    add('decision', { runId: RUN });
    expect(decision()).toBeUndefined();
    add('decision', { approvalId: APPROVAL });
    expect(decision()).toBeUndefined();
  });
});

describe('inbox.list order and filters (L25 §5.4)', () => {
  it('lists unread by urgency then newest, read after, and pages with a cursor', () => {
    const finished = add('finished');
    const mention = add('mention');
    const failed = add('failed');
    const notice = add('notice');
    const readOld = add('automation');
    const decision = add('decision');
    inbox.markRead([readOld], true);
    const items = all();
    expect(items.every((item) => InboxItemSchema.safeParse(item).success)).toBe(true);
    expect(ids(items)).toEqual([decision, failed, mention, finished, notice, readOld]);
    const first = inbox.list({ filter: 'all', limit: 4 });
    const second = inbox.list({ filter: 'all', limit: 4, cursor: first.nextCursor ?? '' });
    expect([...ids(first.items), ...ids(second.items)]).toEqual(ids(items));
    expect(second.nextCursor).toBeNull();
    expect(ids(all('finished'))).toEqual([finished, readOld]);
    expect(ids(inbox.list({ filter: 'finished', showRead: false }).items)).toEqual([finished]);
    expect(ids(all('needs-you'))).toEqual([decision]);
    expect(ids(all('failed'))).toEqual([failed]);
    expect(all('mentions').map((item) => item.title)).toEqual([{ key: 'inbox.mention' }]);
  });

  it('L25 AC 10: inbox.counts equals the renderer unreadCounts on the same data', () => {
    for (const kind of [
      'decision',
      'review',
      'mention',
      'finished',
      'automation',
      'failed',
    ] as const) {
      add(kind);
      add(kind);
    }
    add('notice');
    const [readOne, , snoozedOne] = ids(all());
    inbox.markRead([readOne ?? ''], true);
    inbox.snooze(snoozedOne ?? '', undefined);
    // The same items as the renderer holds them (snoozed ones included, then excluded by id).
    const rendererItems = t.db.conn
      .prepare('select id, kind, read_at is not null as read from inbox_items')
      .all()
      .map((row) => {
        const { id, kind, read } = row as { id: string; kind: string; read: number };
        return { id, kind, read: read === 1 };
      });
    const expected = rendererUnreadCounts(rendererItems, [snoozedOne ?? '']);
    expect(inbox.counts()).toEqual({
      all: expected.all,
      needsYou: expected['needs-you'],
      mentions: expected.mentions,
      finished: expected.finished,
      failed: expected.failed,
    });
  });

  it('latest returns the newest awake items', () => {
    const a = add('finished');
    const b = add('failed');
    const c = add('mention');
    inbox.snooze(c, undefined);
    expect(ids(inbox.latest(undefined))).toEqual([b, a]);
    expect(ids(inbox.latest(1))).toEqual([b]);
  });
});

describe('read state (L25 §3.2, §4.1)', () => {
  it('marks read and unread, skips unknown ids, keeps a pending decision unread', () => {
    const failed = add('failed');
    const pending = add('decision', { needsYouKey: 'run:run_01J00000000000000000000001' });
    const head = t.feed.head();
    const result = inbox.markRead([failed, pending, 'inb_01JZZZZZZZZZZZZZZZZZZZZZZZ'], true);
    expect(result.changeSeq).toBe(head + 1);
    expect(t.feed.read(head)).toMatchObject({
      items: [{ topic: 'inbox', entityId: failed, op: 'upsert' }],
    });
    expect(all().map((item) => [item.id, item.read])).toEqual([
      [pending, false],
      [failed, true],
    ]);
    expect(emitted.at(-1)).toEqual({ name: 'inbox.changed', payload: { unread: 1 } });
    inbox.markRead([failed], false);
    expect(inbox.counts().all).toBe(2);
    // Nothing to change: no feed row.
    expect(inbox.markRead([failed], false).changeSeq).toBe(t.feed.head());
  });

  it('marks all unread items of a filter read', () => {
    add('finished');
    add('automation');
    const failed = add('failed');
    inbox.markAllRead('finished');
    expect(inbox.counts()).toMatchObject({ all: 1, finished: 0, failed: 1 });
    expect(all().find((item) => !item.read)?.id).toBe(failed);
  });

  it('coalesces a repeated key into one unread item (L25 §5.5)', () => {
    const first = add('failed', { coalesceKey: 'failed:cnv_1' });
    const second = add('failed', { coalesceKey: 'failed:cnv_1', bodyText: 'boom' });
    expect(second).toBe(first);
    expect(all()).toMatchObject([{ id: first, count: 2, body: { raw: 'boom' } }]);
    expect(emitted.filter((e) => e.name === 'inbox.item_created')).toHaveLength(1);
  });
});

describe('snooze (L25 §3.2, §4.1)', () => {
  it('L25 AC 9: a snoozed item is hidden from list and counts until `until`, then returns unread without a notification', () => {
    const failed = add('failed');
    inbox.markRead([failed], true);
    const until = new Date(t.clock.now() + HOUR).toISOString();
    expect(inbox.snooze(failed, until).value).toEqual({ until });
    expect(all()).toEqual([]);
    expect(inbox.counts().all).toBe(0);
    emitted.length = 0;
    const head = t.feed.head();

    t.clock.advance(HOUR - 1);
    expect(all()).toEqual([]);
    t.clock.advance(1);
    expect(all()).toMatchObject([{ id: failed, read: false }]);
    expect(all()[0]?.snoozedUntil).toBeUndefined();
    expect(inbox.counts()).toMatchObject({ all: 1, failed: 1 });
    // The wake is a feed row and `inbox.changed`, never a new item or a notification.
    expect(t.feed.read(head)).toMatchObject({
      items: [{ topic: 'inbox', entityId: null, op: 'invalidate' }],
    });
    expect(emitted).toEqual([{ name: 'inbox.changed', payload: { unread: 1 } }]);
  });

  it('R5769: the next item comes back after a wake that could not be written', () => {
    const [first, second] = [add('failed'), add('mention')];
    inbox.snooze(first, new Date(t.clock.now() + HOUR).toISOString());
    inbox.snooze(second, new Date(t.clock.now() + 2 * HOUR).toISOString());
    const room = fullDisk(t.db);
    t.clock.advance(HOUR);
    room();
    expect(ids(all())).toEqual([first]);
    emitted.length = 0;
    t.clock.advance(HOUR);
    expect(emitted).toEqual([{ name: 'inbox.changed', payload: { unread: 2 } }]);
  });

  it('in safe mode arms no wake timer; the lists still hide and return items by time alone', () => {
    inbox.stop();
    inbox = createInbox({
      ...t,
      safeMode: true,
      bus: { emit: (name, payload) => emitted.push({ name, payload }) },
    });
    inbox.start();
    const id = add('mention');
    inbox.snooze(id, new Date(t.clock.now() + HOUR).toISOString());
    expect(all()).toEqual([]);
    const head = t.feed.head();
    emitted.length = 0;
    t.clock.advance(HOUR);
    expect(t.feed.head()).toBe(head);
    expect(emitted).toEqual([]);
    expect(ids(all())).toEqual([id]);
  });

  it('defaults to 3 hours, enforces 15 minutes to 7 days and unknown ids', () => {
    const id = add('mention');
    const now = t.clock.now();
    expect(inbox.snooze(id, undefined).value.until).toBe(
      new Date(now + INBOX_SNOOZE.defaultMs).toISOString(),
    );
    for (const ms of [INBOX_SNOOZE.minMs - 1, INBOX_SNOOZE.maxMs + 1, -HOUR]) {
      expect(() => inbox.snooze(id, new Date(now + ms).toISOString())).toThrow(
        expect.objectContaining({ code: 'inbox.snooze_range' }),
      );
    }
    expect(() => inbox.snooze('inb_01JZZZZZZZZZZZZZZZZZZZZZZZ', undefined)).toThrow(
      expect.objectContaining({ code: 'rpc.not_found' }),
    );
    expect(() => inbox.unsnooze('inb_01JZZZZZZZZZZZZZZZZZZZZZZZ')).toThrow(
      expect.objectContaining({ code: 'rpc.not_found' }),
    );
  });

  it('unsnooze wakes the item unread at once, even beside a newer unread twin', () => {
    const first = add('failed', { coalesceKey: 'failed:x' });
    inbox.snooze(first, undefined);
    const twin = add('failed', { coalesceKey: 'failed:x' });
    expect(twin).not.toBe(first);
    inbox.unsnooze(first);
    expect(ids(all())).toEqual([twin, first]);
    expect(inbox.unsnooze(first).changeSeq).toBe(t.feed.head());
  });
});

describe('keys, not sentences (L00 §4.5)', () => {
  it('L25 AC 17: inbox items store keys: no persisted title_key contains spaces', () => {
    add('finished', { titleParams: { agent: 'Rune' }, bodyKey: 'inbox.run_finished.body' });
    expect(() =>
      inbox.add({ kind: 'failed', titleKey: 'Rune failed to run', href: '/inbox', eventSeq: 1 }),
    ).toThrow(expect.objectContaining({ code: 'core.internal' }));
    expect(() =>
      inbox.add({ kind: 'failed', titleKey: 'inbox.x', href: 'https://evil', eventSeq: 1 }),
    ).toThrow(expect.objectContaining({ code: 'core.internal' }));
    const keys = t.db.conn.prepare('select title_key from inbox_items').pluck().all() as string[];
    expect(keys).toEqual(['inbox.finished']);
    expect(keys.some((key) => key.includes(' '))).toBe(false);
    expect(all()[0]).toMatchObject({
      title: { key: 'inbox.finished', params: { agent: 'Rune' } },
      body: { key: 'inbox.run_finished.body' },
    });
  });
});
