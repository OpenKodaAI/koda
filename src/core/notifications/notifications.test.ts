import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fullDisk, migratedTestDb, type MigratedTestDb } from '../db/testing';
import { KodaError } from '../kernel';
import { notificationsKit, settled } from './testing';

let t: MigratedTestDb;
let kit: ReturnType<typeof notificationsKit>;
const caller = (clientId: string) => ({ principal: 'local-desktop' as const, clientId });

beforeEach(() => {
  t = migratedTestDb();
  kit = notificationsKit(t);
  kit.notifications.start();
});
afterEach(() => t.close());

/** What main reports. */
const present = (route: string | null, idleMs?: number, focused?: boolean) =>
  kit.notifications.handle({ type: 'presence', ...kit.window(route, idleMs, focused) });

describe('whether an item is announced', () => {
  it('L25 AC 11: while the user is active there is no OS notification, and the toast event is emitted', async () => {
    present('/home');
    const id = kit.add('failed');
    await settled();
    expect(kit.desktop.shown).toEqual([]);
    expect(kit.log(id)).toEqual({ state: 'suppressed', reason: 'active' });
    expect(kit.events).toContain('inbox.item_created');
    expect(kit.inbox.notice(id)?.unread).toBe(true);
  });

  it('L25 AC 11: a user who is idle, or in another app, gets the OS notification', async () => {
    present('/home', 60_000);
    const idle = kit.add('failed');
    present('/home', 0, false);
    const away = kit.add('failed');
    await settled();
    expect(kit.desktop.shown.map(({ id }) => id)).toEqual([idle, away]);
    expect(kit.log(idle)).toEqual({ state: 'shown', reason: null });
  });

  it('L25 AC 12: nothing at 23:30 and 07:59, and again at 08:00', async () => {
    kit.settings.doNotDisturb = { enabled: true, from: '22:00', to: '08:00' };
    kit.at('2030-03-10T23:30:00Z');
    const late = kit.add('decision');
    kit.at('2030-03-11T07:59:00Z');
    const early = kit.add('decision');
    await settled();
    expect(kit.desktop.shown).toEqual([]);
    expect(kit.log(late)).toEqual({ state: 'suppressed', reason: 'dnd' });
    expect(kit.log(early)).toEqual({ state: 'suppressed', reason: 'dnd' });
    kit.at('2030-03-11T08:00:00Z');
    const morning = kit.add('decision');
    await settled();
    expect(kit.desktop.shown.map(({ id }) => id)).toEqual([morning]);
  });

  it('L25 AC 16: with `finished` off the item is there and no OS notification is', async () => {
    kit.settings.finished = false;
    const finished = kit.add('finished');
    const automation = kit.add('automation');
    const failed = kit.add('failed');
    await settled();
    expect(kit.desktop.shown.map(({ id }) => id)).toEqual([failed]);
    expect(kit.log(finished)).toEqual({ state: 'suppressed', reason: 'preference' });
    expect(kit.log(automation)).toEqual({ state: 'suppressed', reason: 'preference' });
    expect(kit.inbox.counts()).toMatchObject({ finished: 2, failed: 1 });
  });

  it.each([
    ['needsYou', ['decision', 'review']],
    ['failed', ['failed']],
    ['mentions', ['mention']],
  ] as const)('L25 AC 16: `%s` covers its kinds and no other', async (key, kinds) => {
    kit.settings[key] = false;
    for (const kind of kinds) kit.add(kind);
    await settled();
    expect(kit.desktop.shown).toEqual([]);
    kit.settings[key] = true;
    for (const kind of kinds) kit.add(kind);
    await settled();
    expect(kit.desktop.shown).toHaveLength(kinds.length);
  });

  it('a notice never leaves the inbox', async () => {
    const id = kit.add('notice');
    await settled();
    expect(kit.desktop.shown).toEqual([]);
    expect(kit.log(id)).toEqual({ state: 'suppressed', reason: null });
  });

  it('what is on screen is created read, except a decision', async () => {
    present('/chat/cnv_1?message=msg_9', 3_600_000);
    const seen = kit.add('finished', { href: '/chat/cnv_1' });
    const asked = kit.add('decision', { href: '/chat/cnv_1?message=msg_1' });
    const other = kit.add('failed', { href: '/chat/cnv_2' });
    await settled();
    expect(kit.log(seen)).toEqual({ state: 'suppressed', reason: 'visible' });
    expect(kit.inbox.notice(seen)?.unread).toBe(false);
    expect(kit.inbox.notice(asked)?.unread).toBe(true);
    expect(kit.desktop.shown.map(({ id }) => id)).toEqual([other]);
  });

  it('a page about something else is not the page the item opens', async () => {
    present('/integrations?mcp=one', 3_600_000);
    kit.add('failed', { href: '/integrations?mcp=two' });
    await settled();
    expect(kit.desktop.shown).toHaveLength(1);
  });
});

describe('what the desktop is asked to draw', () => {
  it('L25 §5.9: keys, a short body, and silence unless sounds are on', async () => {
    kit.add('finished', { bodyText: 'x'.repeat(200) });
    kit.settings.sounds = true;
    kit.add('failed', { bodyKey: 'runtime.blocked', bodyParams: { kind: 'codex' } });
    await settled();
    const [first, second] = kit.desktop.shown;
    expect(first).toMatchObject({
      titleKey: 'inbox.run_failed',
      titleParams: { agent: 'Ada' },
      silent: true,
    });
    expect(first?.bodyText).toHaveLength(140);
    expect(second).toMatchObject({
      bodyKey: 'runtime.blocked',
      bodyParams: { kind: 'codex' },
      silent: false,
    });
  });

  it('L25 §5.9: five a minute, then one summary with the number', async () => {
    const ids = Array.from({ length: 8 }, () => kit.add('failed'));
    await settled();
    expect(kit.desktop.shown.slice(0, 5).map(({ id }) => id)).toEqual(ids.slice(0, 5));
    expect(kit.desktop.shown.slice(5)).toEqual(
      [1, 2, 3].map((count) => ({
        id: 'many',
        titleKey: 'notify.many',
        titleParams: { count },
        href: '/inbox',
        silent: true,
      })),
    );
    kit.inbox.markRead(ids.slice(5), true);
    expect(kit.desktop.withdrawn).toEqual(['many']);
    t.clock.advance(60_000);
    const later = kit.add('failed');
    await settled();
    expect(kit.desktop.shown.at(-1)?.id).toBe(later);
  });

  it('L25 §5.5: one new notification per item in ten minutes, under the same id', async () => {
    const again = () => kit.add('failed', { coalesceKey: 'failed:cnv_1', href: '/chat/cnv_1' });
    const id = again();
    await settled();
    again();
    t.clock.advance(599_000);
    again();
    await settled();
    expect(kit.desktop.shown).toHaveLength(1);
    t.clock.advance(1_000);
    expect(again()).toBe(id);
    await settled();
    expect(kit.desktop.shown.map((n) => n.id)).toEqual([id, id]);
  });

  it('L16 AC 16, L18 AC 9 and L18 AC 75: an item of another module is announced once a day or per automation', async () => {
    const review = () => kit.add('review', { coalesceKey: 'mcp-review:notion:1' });
    const trouble = () => kit.add('failed', { coalesceKey: 'automation:aut_1' });
    const ids = [review(), trouble()];
    await settled();
    expect([review(), trouble()]).toEqual(ids);
    await settled();
    expect(kit.desktop.shown.map(({ id }) => id)).toEqual(ids);
  });

  it('L25 §4.2: reading, answering or snoozing an item withdraws its notification', async () => {
    const read = kit.add('failed');
    const asked = kit.add('decision', { needsYouKey: 'run:run_1' });
    const later = kit.add('failed');
    await settled();
    kit.inbox.markRead([read], true);
    t.db.write((tx) => kit.inbox.resolve({ needsYouKey: 'run:run_1' }, 'allow_once', tx));
    kit.inbox.snooze(later, undefined);
    expect(kit.desktop.withdrawn).toEqual([read, asked, later]);
  });

  it('L25 AC 9: a snoozed item comes back without a notification', async () => {
    const id = kit.add('failed');
    await settled();
    kit.inbox.snooze(id, undefined);
    t.clock.advance(3 * 3_600_000);
    await settled();
    expect(kit.inbox.notice(id)?.unread).toBe(true);
    expect(kit.desktop.shown).toHaveLength(1);
  });

  it('a click opens the item, and an open decision stays unread', async () => {
    const failed = kit.add('failed');
    const asked = kit.add('decision', { needsYouKey: 'run:run_1' });
    for (const id of [failed, asked, 'many'])
      kit.notifications.handle({ type: 'notify.clicked', id });
    expect(kit.inbox.notice(failed)?.unread).toBe(false);
    expect(kit.inbox.notice(asked)?.unread).toBe(true);
  });
});

describe('when the desktop does not show it', () => {
  it('L25 §6: a refusal of the system is recorded, and the inbox still works', async () => {
    kit.desktop.state.refusal = new KodaError('core.no_host', { detail: 'os-denied' });
    const id = kit.add('failed');
    await settled();
    expect(kit.log(id)).toEqual({ state: 'failed', reason: 'os-denied' });
    expect(kit.inbox.counts().failed).toBe(1);
  });

  it('R5664: Settings can say that the system refuses, until it takes one again', async () => {
    const blocked = () => kit.notifications.service.status?.({} as never, {} as never);
    const refusal = new KodaError('core.no_host', { detail: 'os-denied' });
    expect(blocked()).toEqual({ blocked: false });
    kit.desktop.state.refusal = refusal;
    kit.add('failed');
    const before = t.feed.head();
    await settled();
    expect(blocked()).toEqual({ blocked: true });
    expect(t.feed.head()).toBe(before + 1);
    // The next one says nothing new.
    kit.add('failed');
    const told = t.feed.head();
    await settled();
    expect(t.feed.head()).toBe(told);
    kit.desktop.state.refusal = undefined;
    await kit.notifications.service.test?.({ kind: 'failed' } as never, {} as never);
    expect(blocked()).toEqual({ blocked: false });
    kit.desktop.state.refusal = refusal;
    kit.add('failed');
    await settled();
    expect(kit.reopen().service.status?.({} as never, {} as never)).toEqual({ blocked: true });
  });

  it('R5769: a notice that cannot be written down ends nothing, and the next one is told', async () => {
    const blocked = () => kit.notifications.service.status?.({} as never, {} as never);
    kit.desktop.state.refusal = new KodaError('core.no_host', { detail: 'os-denied' });
    kit.add('failed');
    const room = fullDisk(t.db);
    await settled();
    room();
    // What was not stored is not said to be so either.
    expect(blocked()).toEqual({ blocked: false });
    kit.add('failed');
    await settled();
    expect(blocked()).toEqual({ blocked: true });
  });

  it('L25 §6: after a restart, what nobody could show is shown once, if it is unread and new', async () => {
    kit.desktop.state.refusal = new KodaError('core.unavailable');
    const old = kit.add('failed');
    t.clock.advance(9 * 60_000);
    const read = kit.add('failed');
    const fresh = kit.add('failed');
    await settled();
    expect(kit.log(fresh)).toBeUndefined();
    kit.inbox.markRead([read], true);
    kit.desktop.state.refusal = undefined;
    t.clock.advance(2 * 60_000);
    kit.reopen().start();
    await settled();
    expect(kit.desktop.shown.map(({ id }) => id)).toEqual([fresh]);
    expect(kit.log(old)).toBeUndefined();
    kit.reopen().start();
    await settled();
    expect(kit.desktop.shown).toHaveLength(1);
  });

  it('news that arrives late waits in the inbox', async () => {
    const id = kit.add('failed', { at: t.clock.now() - 11 * 60_000 });
    await settled();
    expect(kit.desktop.shown).toEqual([]);
    expect(kit.log(id)).toEqual({ state: 'suppressed', reason: null });
  });

  it('with no desktop nothing is recorded as shown, and the preview says so', async () => {
    const alone = notificationsKit(t, { attached: false });
    alone.notifications.start();
    const id = alone.add('failed');
    await settled();
    expect(alone.log(id)).toBeUndefined();
    await expect(
      Promise.resolve(alone.notifications.service.test?.({ kind: 'failed' }, caller('a'))),
    ).rejects.toMatchObject({ code: 'core.no_host' });
  });

  it('L25 §3.2: the preview shows one notification of the chosen kind and writes no item', async () => {
    await kit.notifications.service.test?.({ kind: 'mentions' }, caller('a'));
    expect(kit.desktop.shown).toEqual([
      {
        id: 'test-mentions',
        titleKey: 'notify.test.mentions',
        href: '/settings/notifications',
        silent: true,
      },
    ]);
    expect(kit.inbox.counts().all).toBe(0);
  });
});

describe('presence', () => {
  it('L25 §3.2: a window belongs to the client that named it first', () => {
    const { service, release } = kit.notifications;
    void service.setPresence?.(kit.window('/home'), caller('a'));
    expect(() => service.setPresence?.(kit.window('/tasks'), caller('b'))).toThrowError(
      expect.objectContaining({ code: 'rpc.forbidden' }),
    );
    expect(kit.notifications.viewing('/home')).toBe(true);
    release('a');
    expect(kit.notifications.viewing('/home')).toBe(false);
    void service.setPresence?.(kit.window('/tasks'), caller('b'));
    expect(kit.notifications.viewing('/tasks')).toBe(true);
  });
});

describe('the badge', () => {
  it('L25 AC 15: it equals needsYou.count, and is 0 when the setting is off', async () => {
    const change = async (count: number) => {
      kit.waiting.count = count;
      kit.notifications.refreshBadge();
      await settled();
    };
    await change(2);
    await change(3);
    kit.settings.badge = false;
    await change(3);
    kit.settings.badge = true;
    await change(3);
    expect(kit.desktop.badges).toEqual([0, 2, 3, 0, 3]);
  });

  it('L25 AC 15: a restart counts again', async () => {
    kit.waiting.count = 4;
    kit.reopen().start();
    await settled();
    expect(kit.desktop.badges.at(-1)).toBe(4);
  });
});
