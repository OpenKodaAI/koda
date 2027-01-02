import { afterEach, beforeEach, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import type { InboxService, NewInboxItem } from './ports';
import { createInbox } from './service';

/** What is in front of the person does not also wait in the inbox (L25 §5.10). */

const CHAT = '/chat/cnv_1';
const DEVICE = 'device:dev_00000000000000000000000001';

let t: MigratedTestDb;
let inbox: InboxService;
let shown: string;
let changes: number;
let seq: number;

beforeEach(() => {
  t = migratedTestDb();
  shown = '/tasks';
  changes = 0;
  seq = 0;
  inbox = createInbox({
    ...t,
    bus: { emit: (name) => (changes += name === 'inbox.changed' ? 1 : 0) },
  });
  inbox.attachNotices({
    added: () => false,
    changed: () => {},
    visible: (href) => href.split('?')[0] === shown,
  });
});
afterEach(() => {
  inbox.stop();
  t.close();
});

function add(kind: NewInboxItem['kind'], href = `${CHAT}?message=msg_1`): string {
  t.clock.advance(1_000);
  return inbox.add({ kind, titleKey: `inbox.${kind}`, href, eventSeq: ++seq }).id;
}
function goTo(route: string): void {
  shown = route;
  inbox.looked();
}
const unread = (viewer?: Parameters<InboxService['list']>[1]) =>
  inbox.list({ filter: 'all', showRead: false }, viewer).items.map(({ id }) => id);

it('L25 AC 42: a question on screen is not listed here, and is for a device', () => {
  const id = add('decision');
  const other = add('decision', '/chat/cnv_2');
  expect(unread()).toEqual([other, id]);
  goTo(CHAT);
  expect(unread()).toEqual([other]);
  expect(inbox.counts()).toMatchObject({ all: 1, needsYou: 1 });
  expect(inbox.latest(5).map((item) => item.id)).toEqual([other]);
  expect(unread(DEVICE)).toEqual([other, id]);
  expect(inbox.counts(DEVICE)).toMatchObject({ all: 2, needsYou: 2 });
  goTo('/tasks');
  expect(unread()).toEqual([other, id]);
});

it('tells the clients when a question that came up on screen is left unanswered', () => {
  goTo(CHAT);
  const id = add('decision');
  expect(unread()).toEqual([]);
  const before = changes;
  goTo('/tasks');
  expect(changes).toBe(before + 1);
  expect(unread()).toEqual([id]);
  // Another page without the question changes nothing for the inbox.
  goTo('/settings');
  expect(changes).toBe(before + 1);
});

it('news is read once its page was on screen, and stays read', () => {
  const news = add('finished', CHAT);
  const mention = add('mention', '/tasks');
  goTo(CHAT);
  expect(unread()).toEqual([mention]);
  goTo('/settings');
  expect(unread()).toEqual([mention]);
  expect(inbox.list({ filter: 'finished' }).items).toMatchObject([{ id: news, read: true }]);
});
