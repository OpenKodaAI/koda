import { beforeAll, describe, expect, it } from 'vitest';
import type { CoreInboxItem } from '@/services';
import { initI18n } from '@/shared/i18n';
import { canMarkAllRead, groupRows, stepSelection, toEntry } from './inbox-view';
import { entry } from './test-entry';

beforeAll(() => initI18n({}, 'en'));

const item = (more: Partial<CoreInboxItem>): CoreInboxItem => ({
  id: 'inb_01JM0CK0000000000000000001',
  kind: 'decision',
  title: { raw: 'Raw <b>title</b>' },
  body: null,
  href: '/tasks/tsk_1',
  count: 1,
  at: '2026-12-10T10:00:00.000Z',
  read: false,
  ...more,
});
const approvalId = 'apr_01JM0CK0000000000000000001' as const;

describe('toEntry (L25 §9)', () => {
  it('translates a key with its params and keeps raw text as it is', () => {
    const title = { key: 'inbox.run_failed', params: { agent: 'Nova' } };
    expect(toEntry(item({ title, body: { raw: 'Plain' } }))).toMatchObject({
      title: "Nova's run failed",
      body: 'Plain',
    });
    expect(toEntry(item({})).title).toBe('Raw <b>title</b>');
  });

  it('knows a decision that waits from one that is over', () => {
    const waiting = (more: Partial<CoreInboxItem>) => toEntry(item(more)).waiting;
    const decision = { approvalId, options: ['deny' as const] };
    expect(waiting({ decision })).toBe(true);
    expect(waiting({ decision: { ...decision, options: [] } })).toBe(true);
    expect(waiting({ decision: { ...decision, resolvedOptionId: 'deny' } })).toBe(false);
    expect(waiting({ title: { key: 'inbox.form', params: { agent: 'Nova' } } })).toBe(true);
    expect(waiting({ title: { key: 'mcp.auth_required', params: {} } })).toBe(true);
    const many = { key: 'inbox.decision.many', params: { agent: 'Nova', count: 3 } };
    expect(waiting({ title: many, count: 3 })).toBe(true);
    const sendAll = { id: 'send-all' as const, labelKey: 'inbox.action.send_all' };
    expect(waiting({ variant: 'task-push', actions: [sendAll] })).toBe(true);
    // A request that expired or was withdrawn only opens.
    expect(waiting({})).toBe(false);
    expect(waiting({ kind: 'failed' })).toBe(false);
  });
});

describe('canMarkAllRead (L25 §4.1)', () => {
  const asks = entry({ kind: 'decision', waiting: true });

  it('needs an unread item that is no pending decision', () => {
    expect(canMarkAllRead([], false)).toBe(false);
    expect(canMarkAllRead([asks, entry({ read: true })], false)).toBe(false);
    expect(canMarkAllRead([asks, entry()], false)).toBe(true);
  });

  it('counts on the next page only while no read item was reached', () => {
    expect(canMarkAllRead([asks], true)).toBe(true);
    expect(canMarkAllRead([asks, entry({ read: true })], true)).toBe(false);
  });
});

describe('stepSelection', () => {
  it('moves within the list and stops at its ends', () => {
    expect(stepSelection(['a', 'b'], undefined, 1)).toBe('a');
    expect(stepSelection(['a', 'b'], 'a', 1)).toBe('b');
    expect(stepSelection(['a', 'b'], 'b', 1)).toBe('b');
    expect(stepSelection([], 'a', 1)).toBeUndefined();
  });
});

describe('groupRows (R5784)', () => {
  it('puts a heading over each stretch and keeps the order of the Core', () => {
    const rows = [
      entry({ id: 'inb_1', kind: 'decision' }),
      entry({ id: 'inb_2', kind: 'failed' }),
      entry({ id: 'inb_3', kind: 'mention' }),
      entry({ id: 'inb_4', kind: 'finished' }),
      entry({ id: 'inb_5', kind: 'decision', read: true }),
    ];
    const groups = groupRows(rows);
    expect(groups.map((group) => group.id)).toEqual(['needs-you', 'failed', 'news', 'earlier']);
    expect(groups.flatMap((group) => group.rows)).toEqual(rows);
    expect(groupRows([])).toEqual([]);
  });
});
