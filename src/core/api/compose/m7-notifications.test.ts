import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { createEventStore } from '../../db';
import { seedToolRun, type MigratedTestDb } from '../../db/testing';
import { tempDir } from '../../kernel/testing';
import { noHostBridge } from '..';
import {
  createInProcessClient,
  fakeHostBridge,
  openTestCore,
  type FakeHostBridge,
} from '../testing';

const MIN = 60_000;
const tid = (prefix: string, n: number) => `${prefix}_${String(n).padStart(26, '0')}`;

let dir: ReturnType<typeof tempDir>;
let bridge: FakeHostBridge;
let t: ReturnType<typeof openTestCore>;
let client: KodaClient;

function open(clockStart?: number): void {
  bridge = fakeHostBridge({
    'vault.anchorRead': () => ({ unsupported: true }),
    'notify.show': () => ({ ok: true }),
    'notify.withdraw': () => ({ ok: true }),
    'os.setBadge': () => ({ ok: true }),
  });
  t = openTestCore({}, dir.path, {
    ports: { hostBridge: bridge },
    ...(clockStart === undefined ? {} : { clockStart }),
  });
  client = createInProcessClient(t.core, 'local-desktop');
}
beforeEach(() => {
  dir = tempDir();
  open();
});
afterEach(() => {
  t.close();
  dir.cleanup();
});

const called = (method: string) =>
  bridge.calls.filter((call) => call.method === method).map((call) => call.params);
const settled = () => new Promise((resolve) => setImmediate(resolve));

/** Stores an event and lets the consumers follow it. */
function record(name: string, payload: Record<string, unknown>): void {
  const events = createEventStore({ db: t.core.db, clock: t.clock, ids: t.ids });
  t.core.db.write((tx) => {
    events.append(tx, { name, principal: 'system', payload: payload as never });
    t.core.feed.append(tx, [{ topic: 'conversations', entityId: null, op: 'invalidate' }]);
  });
}

/** An approval that blocks no run: one needs-you row and one decision each. */
function ask(n: number, runId: string | null = null): string {
  const id = tid('apr', n);
  const kind = runId === null ? 'remote_call' : 'memory.write';
  const now = t.clock.now();
  t.core.db.write((tx) =>
    tx.conn
      .prepare(
        `insert into approvals (id, run_id, kind, blocking, tool_name, reason_codes, details, options,
           requested_at, expires_at) values (?, ?, ?, 0, 'x', '[]', '[]', '["allow-once","deny"]', ?, ?)`,
      )
      .run(id, runId, kind, now, now + 60 * MIN),
  );
  record('approval.requested', {
    approvalId: id,
    kind,
    answerableBy: 'any',
    ...(runId && { runId }),
  });
  return id;
}

function answer(id: string): void {
  t.core.db.write((tx) =>
    tx.conn.prepare("update approvals set state = 'cancelled' where id = ?").run(id),
  );
  record('approval.resolved', {
    approvalId: id,
    kind: 'remote_call',
    answer: null,
    answeredBy: null,
    resolutionReason: 'superseded',
  });
}

describe('notifications in the composed Core', () => {
  it('L25 AC 15: the badge follows needsYou.count, survives a restart and is 0 when it is off', async () => {
    const count = async () => (await client.needsYou.count({})).count;
    const setBadge = (on: boolean) =>
      client.settings.set({ key: 'notifications.badge', value: on });
    const badge = () => called('os.setBadge').at(-1);
    // A question about a run that ended. One of a phone would end with the Core (L09 §5.8.3).
    const { runId } = seedToolRun({ db: t.core.db, ids: t.ids } as MigratedTestDb);
    t.core.db.write(({ conn }) =>
      conn.prepare("update runs set status = 'completed' where id = ?").run(runId),
    );
    const [first] = [ask(1), ask(2, runId)];
    await vi.waitFor(async () => expect(badge()).toEqual({ count: await count() }));
    expect(await count()).toBe(2);
    answer(first);
    await vi.waitFor(() => expect(badge()).toEqual({ count: 1 }));

    const now = t.clock.now();
    t.close();
    open(now + MIN);
    await vi.waitFor(() => expect(badge()).toEqual({ count: 1 }));

    await setBadge(false);
    await vi.waitFor(() => expect(badge()).toEqual({ count: 0 }));
    ask(3);
    await settled();
    expect(await count()).toBe(2);
    expect(badge()).toEqual({ count: 0 });
    await setBadge(true);
    await vi.waitFor(() => expect(badge()).toEqual({ count: 2 }));
  });

  it('L25 AC 7: answering elsewhere withdraws the notification of the decision', async () => {
    const id = ask(1);
    await vi.waitFor(() => expect(called('notify.show')).toHaveLength(1));
    const [shown] = called('notify.show') as { id: string; href: string }[];
    expect(shown).toMatchObject({ href: '/inbox', silent: true });
    await settled();
    answer(id);
    await vi.waitFor(() => expect(called('notify.withdraw')).toEqual([{ id: shown?.id }]));
  });

  it('L25 AC 11: while a focused window is in use the item is a feed row and no OS notification', async () => {
    const at = new Date(t.clock.now()).toISOString();
    t.core.hostMessage({
      type: 'presence',
      windowId: 'main',
      focused: true,
      visibleRoute: '/home',
      lastInputAt: at,
    });
    ask(1);
    await settled();
    expect(called('notify.show')).toEqual([]);
    expect((await client.inbox.list({ filter: 'needs-you' })).items).toHaveLength(1);
    t.core.hostMessage({
      type: 'presence',
      windowId: 'main',
      focused: false,
      visibleRoute: null,
      lastInputAt: at,
    });
    ask(2);
    await vi.waitFor(() => expect(called('notify.show')).toHaveLength(1));
  });

  it('L25 §5.10: a window attached by itself reports its presence, and it ends with its connection', async () => {
    await client.notifications.setPresence({
      windowId: 'web',
      focused: true,
      visibleRoute: '/home',
      lastInputAt: new Date(t.clock.now()).toISOString(),
    });
    ask(1);
    await settled();
    expect(called('notify.show')).toEqual([]);
    t.core.recordClient('disconnected', {
      clientId: 'in-process',
      kind: 'dev-attach',
      principal: 'local-desktop',
    });
    ask(2);
    await vi.waitFor(() => expect(called('notify.show')).toHaveLength(1));
  });
});

it('L01 AC 28: without main, the wake timers and the login item answer `core.no_host`', async () => {
  const absent = { code: 'core.no_host' };
  const at = '2030-01-01T00:00:00.000Z';
  await expect(noHostBridge.call('power.scheduleWake', { at })).rejects.toMatchObject(absent);
  await expect(noHostBridge.call('power.cancelAllWakes', {})).rejects.toMatchObject(absent);
  await expect(noHostBridge.call('loginItem.remove', {})).rejects.toMatchObject(absent);
});
