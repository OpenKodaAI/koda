import { expect, it, vi } from 'vitest';
import { migratedTestDb } from '../db/testing';
import type { Escalation } from './ports';
import { notificationsKit } from './testing';

const MINUTE = 60_000;
const DEVICE = 'dev_01JF0000000000000000000000';

/** L25 §5.11 over the real inbox, with a push that says whom it reached. */
function kit(after: number | null = 0) {
  const t = migratedTestDb();
  const rows: { itemId: string; since: number }[] = [];
  const push = vi.fn<Escalation['push']>((_message, _wanted, ended) => {
    ended(DEVICE, true);
    return Promise.resolve();
  });
  const k = notificationsKit(t, { escalation: { push, waiting: () => rows } });
  k.settings.escalateAfterMinutes = after;
  k.notifications.start();
  function wait() {
    const itemId = k.add('decision');
    rows.push({ itemId, since: t.clock.now() });
    k.notifications.escalate();
    return itemId;
  }
  const log = (itemId: string) =>
    t.db.conn
      .prepare(
        "select target, state from notification_log where inbox_item_id = ? and target <> 'os'",
      )
      .all(itemId);
  return { ...k, t, rows, push, wait, log };
}

it('L25 §5.11: says what waits once, after the time the person chose', () => {
  const k = kit(3);
  const itemId = k.wait();
  k.t.clock.advance(3 * MINUTE - 1);
  expect(k.push).not.toHaveBeenCalled();
  k.t.clock.advance(1);
  expect(k.push).toHaveBeenCalledOnce();
  expect(k.push.mock.calls[0]?.[0]).toMatchObject({ itemId, titleParams: { agent: 'Ada' } });
  k.t.clock.advance(30 * MINUTE);
  expect(k.push).toHaveBeenCalledOnce();
  expect(k.log(itemId)).toEqual([{ target: `device:${DEVICE}`, state: 'escalated' }]);
});

it('L25 §5.11: a wait that ends and comes back is told again, and a restart is not a new one', () => {
  const k = kit();
  const itemId = k.wait();
  expect(k.push).toHaveBeenCalledOnce();
  k.notifications.stop();
  k.reopen().start();
  expect(k.push).toHaveBeenCalledOnce();
  k.rows.length = 0;
  k.t.clock.advance(MINUTE);
  k.rows.push({ itemId, since: k.t.clock.now() });
  k.reopen().start();
  expect(k.push).toHaveBeenCalledTimes(2);
});

it('L25 §5.11: a person at the desktop, quiet hours, a read item and "never" keep it quiet', () => {
  const never = kit(null);
  never.wait();
  never.t.clock.advance(60 * MINUTE);
  expect(never.push).not.toHaveBeenCalled();

  const k = kit();
  const owner = { principal: 'local-desktop', clientId: 'c1' } as const;
  k.notifications.service.setPresence?.(k.window('/inbox'), owner);
  k.wait();
  expect(k.push).not.toHaveBeenCalled();
  // They leave the computer, and the wait goes on.
  k.t.clock.advance(MINUTE);
  expect(k.push).toHaveBeenCalledOnce();

  k.settings.doNotDisturb = { enabled: true, from: '00:00', to: '00:00' };
  k.wait();
  k.t.clock.advance(10 * MINUTE);
  expect(k.push).toHaveBeenCalledOnce();
  k.settings.doNotDisturb = { enabled: false, from: '00:00', to: '00:00' };
  const [, second] = k.rows;
  k.inbox.markRead([second?.itemId ?? ''], true);
  k.t.clock.advance(10 * MINUTE);
  expect(k.push).toHaveBeenCalledOnce();
});

it('L25 §5.11: what waits for its turn is asked again before it goes', () => {
  const k = kit();
  k.push.mockImplementation(() => new Promise(() => undefined));
  const itemId = k.wait();
  const wanted = k.push.mock.calls[0]?.[1];
  expect(wanted?.()).toBe(true);
  k.inbox.markRead([itemId], true);
  expect(wanted?.()).toBe(false);
  // Nobody was told, so nothing says so.
  expect(k.log(itemId)).toEqual([]);
});
