import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { createEventBus, type KernelEvents } from '../../kernel';
import { fakeHostBridge } from '../testing';
import { POLL, desktopFixture } from './m4-fixture';
import { buildStatusParts } from './m8-status';
import { statusWindow } from './m8-status-fixture';
import type { Kernel } from './types';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
const MIB = 1_024 * 1_024;

let t: MigratedTestDb;
beforeEach(() => {
  t = migratedTestDb();
});
afterEach(() => t.close());

function parts() {
  const bus = createEventBus<KernelEvents>();
  const hostBridge = fakeHostBridge({
    'os.openExternal': () => ({ ok: true }),
    'os.appMetrics': () => ({ processes: [], online: true }),
  });
  const kernel: Pick<Kernel, 'db' | 'clock' | 'feed' | 'logger' | 'bus'> & {
    ports: Pick<Kernel['ports'], 'hostBridge' | 'runtime'>;
  } = {
    ...t,
    bus,
    ports: { hostBridge, runtime: { platform: process.platform, node: process.versions.node } },
  };
  const hostId = t.ids.next('hst');
  const forward = vi.fn(() => Promise.resolve({ localUrl: 'http://127.0.0.1:4000' } as never));
  const runNow = vi.fn((ids: readonly string[] = []) => ({ started: ids.length }));
  const built = buildStatusParts(kernel as Kernel, {
    processes: { owners: { running: () => [] }, probe: { run: vi.fn() } },
    terminals: { pids: () => [] },
    ports: {
      ports: () => [
        { port: 5_173, label: 'vite', pid: 1, hostId: null },
        { port: 3_000, label: 'studio · node', pid: 1, hostId },
        { port: 3_001, label: 'studio · api', pid: 1, hostId, localUrl: 'http://127.0.0.1:4001' },
      ],
    },
    code: {
      ofConversation: () => null,
      follow: () => () => undefined,
      worktree: () => null,
      onChanged: () => () => undefined,
    },
    providers: { chips: { chips: () => [] } },
    hosts: {
      counts: () => ({ online: 1, total: 1 }),
      onStatus: () => () => undefined,
      forwards: { open: forward, onChange: () => () => undefined },
    },
    standing: undefined,
    remote: { snapshot: () => undefined },
    sync: [{ kind: 'catalogue', runNow }],
  });
  const changed = vi.fn();
  built.onChanged(changed);
  return { ...built, bus, hostBridge, runNow, changed, hostId, forward };
}
const context = { principal: 'local-desktop', clientId: 'test' } as const;

it('L22 AC 12: opens only a port of the list, and never an address of the caller', async () => {
  const { services, hostBridge } = parts();
  await expect(services.openPort?.({ port: 8_080 }, context)).rejects.toMatchObject({
    code: 'status.port_not_listed',
  });
  expect(hostBridge.calls).toEqual([]);
  await expect(services.openPort?.({ port: 5_173 }, context)).resolves.toMatchObject({
    value: { ok: true },
  });
  expect(hostBridge.calls).toEqual([
    {
      method: 'os.openExternal',
      params: { url: 'http://localhost:5173/', source: 'server' },
    },
  ]);
});

it('L22 §5.4: a port of a host is brought here first, and only once', async () => {
  const { services, hostBridge, hostId, forward } = parts();
  const opened = () => hostBridge.calls.map(({ params }) => (params as { url: string }).url);
  await expect(services.openPort?.({ port: 3_000 }, context)).rejects.toMatchObject({
    code: 'status.port_not_listed',
  });
  await expect(services.openPort?.({ port: 5_173, hostId }, context)).rejects.toMatchObject({
    code: 'status.port_not_listed',
  });
  await services.openPort?.({ port: 3_000, hostId }, context);
  expect(forward).toHaveBeenCalledExactlyOnceWith({
    hostId,
    remotePort: 3_000,
    by: 'local-desktop',
  });
  await services.openPort?.({ port: 3_001, hostId }, context);
  expect(forward).toHaveBeenCalledOnce();
  expect(opened()).toEqual(['http://127.0.0.1:4000', 'http://127.0.0.1:4001']);
});

it('L22 §4.2: main tells when the computer goes offline, and only a change is news', () => {
  const { sources, bus, changed } = parts();
  t.db.conn.prepare("insert into sync_jobs (id, kind) values ('catalogue:x', 'catalogue')").run();
  bus.emit('network.changed', { online: true });
  expect(sources.sync?.view().sync).toBe('synced');
  changed.mockClear();
  bus.emit('network.changed', { online: true });
  expect(changed).not.toHaveBeenCalled();
  bus.emit('network.changed', { online: false });
  expect(changed).toHaveBeenCalledOnce();
  expect(sources.sync?.view().sync).toBe('offline');
});

it('L22 AC 33 (Core half): a window that opens after 40 s gets the old number with its time', async () => {
  // The process table is the one of this system.
  const app = await desktop(undefined, process.platform);
  const bridge = app.hostBridge;
  const { call } = bridge;
  let measured = 0;
  vi.spyOn(bridge, 'call').mockImplementation((method, params) => {
    if (method !== 'os.appMetrics') return call(method, params);
    measured += 1;
    const main = { pid: 1, type: 'Browser', memoryBytes: 64 * MIB, cpuPercent: 0 };
    return Promise.resolve({ online: true, processes: [main] } as never);
  });
  expect(measured).toBe(0);
  const first = await statusWindow(app);
  await first.shows({ sampledAt: expect.any(String) as string }, 50);
  const { memoryBytes, sampledAt, processes } = first.now();
  expect(memoryBytes).toBeGreaterThan(64 * MIB);
  expect(processes).toContainEqual(expect.objectContaining({ category: 'main' }));

  await app.client.status.setVisibility({
    clientId: 'in-process',
    visible: false,
    focused: false,
  });
  const before = measured;
  app.clock.advance(40_000);
  expect(measured).toBe(before);
  const second = await statusWindow(app, { clientId: 'second' });
  expect(second.first()).toMatchObject({ memoryBytes, sampledAt });
  expect(app.clock.now() - Date.parse(second.first().sampledAt ?? '')).toBeGreaterThan(30_000);

  const rows = await app.client.status.processes({});
  expect(rows).toContainEqual(expect.objectContaining({ pid: process.pid, category: 'core' }));
});

it('L22 AC 14 and 15: the refresh of the catalogue is a job, and a request starts it once', async () => {
  const app = await desktop();
  const job = async () =>
    (await app.client.status.snapshot({})).syncDetail.jobs.find((j) => j.kind === 'catalogue');
  // The first refresh waits a while after the start. The fixture has no catalogue, so it fails.
  await expect
    .poll(() => {
      app.clock.advance(10_000);
      return job();
    }, POLL)
    .toMatchObject({ state: 'failing' });
  app.clock.advance(60_000);
  expect((await app.client.status.syncNow({ kinds: ['forge'] })).value).toEqual({ started: 0 });
  expect((await app.client.status.syncNow({})).value).toEqual({ started: 1 });
  expect((await app.client.status.syncNow({})).value).toEqual({ started: 0 });
});

it('L22 AC 29: the bell counts what is unread and awake, as the inbox does', async () => {
  const app = await desktop();
  const add = (n: number) => {
    const id = `inb_${String(n).padStart(26, '0')}`;
    app.db
      .prepare(
        `insert into inbox_items (id, kind, title_key, href, event_seq, at, created_at)
         values (?, 'notice', 'inbox.notice', '/', ?, ?, ?)`,
      )
      .run(id, n, app.clock.now(), app.clock.now());
    return id;
  };
  const counts = async () => (await app.client.inbox.counts({})).all;
  const [one, two] = [add(1), add(2)];
  const window = await statusWindow(app);
  await window.shows({ notificationsUnread: 2 });
  expect(await counts()).toBe(2);
  await app.client.inbox.markRead({ ids: [one], read: true });
  await window.shows({ notificationsUnread: 1 });
  await app.client.inbox.snooze({ id: two });
  await window.shows({ notificationsUnread: 0 });
  expect(await counts()).toBe(0);
});
