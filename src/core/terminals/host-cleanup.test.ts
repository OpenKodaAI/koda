import { it, expect, vi } from 'vitest';
import { migratedTestDb, projectFixture } from '../db/testing';
import { sealReplacement, storageLayout } from '../storage';
import { hostFixture } from '../../../test/fixtures/m6-terminal-host';
import { owner } from '../../../test/fixtures/m6-terminal-session';
import { phone, yes } from '../../../test/fixtures/m6-terminal-remote';
import { deferred } from './bridge';

async function lost() {
  const t = migratedTestDb();
  const f = hostFixture(t, projectFixture(t));
  const id = await f.start();
  f.link().abort();
  return { ...f, id };
}

it('L20 AC 20: a simulated offline close prompts once, disappears and retries on the original host only', async () => {
  const f = await lost();
  const { id, hostId } = f;
  const closed = vi.fn(),
    opened = vi.fn(),
    exited = vi.fn();
  f.domainBus.on('terminal.closed', closed);
  f.domainBus.on('terminal.opened', opened);
  f.domainBus.on('terminal.exited', exited);
  const pending = f.service.closeTerminal({ id }, phone);
  expect(f.latest()).toMatchObject({ id, path: 'code.closeTerminal' });
  f.latest().answer(yes);
  await pending;
  expect(closed).toHaveBeenCalledExactlyOnceWith({ terminalId: id });
  expect(exited).not.toHaveBeenCalled();
  expect(f.sessions.current(id)).toBeUndefined();
  expect(f.server.size).toBe(1);
  const marker = 'close:' + hostId + ':koda-' + id;
  const row = f.db.conn.prepare('select * from terminals where id=?');
  expect(row.get(id)).toEqual({
    id,
    host_id: hostId,
    repo_id: null,
    worktree_id: null,
    title: '',
    cwd: '',
    shell: '',
    kind: 'user',
    state: 'exited',
    tmux_session: marker,
    exit_code: null,
    scrollback_blob_id: null,
    cols: 2,
    rows: 1,
    created_at: 0,
    last_output_at: null,
  });
  const head = f.feed.head();
  const sessions = await f.reopen();
  expect(sessions.current(id)).toBeUndefined();
  expect(await sessions.service.listTerminals({}, owner)).toEqual([]);
  for (const action of [
    () => sessions.service.attachTerminal({ id }, owner),
    () => sessions.service.restartTerminal({ id }, phone),
    () => sessions.service.closeTerminal({ id }, phone),
    () => sessions.service.killTerminal({ id }, phone),
    () => sessions.service.writeTerminal({ id, data: 'x' }, phone),
  ])
    await expect(Promise.resolve().then(async () => action())).rejects.toMatchObject({
      code: 'rpc.not_found',
    });
  expect(f.requests).toHaveLength(1);
  expect(JSON.stringify(f.requests)).not.toContain(marker);
  expect(JSON.stringify(f.db.conn.prepare('select * from change_feed').all())).not.toContain(
    marker,
  );
  expect(JSON.stringify(f.db.conn.prepare('select * from events').all())).not.toContain(marker);
  await f.notify(f.ids.next('hst'));
  await f.replace(false);
  f.target.mockReturnValueOnce(f.ids.next('hst'));
  await f.replace(true);
  expect(f.command('kill-session')).toHaveLength(0);
  f.exec.mockRejectedValueOnce(new Error('offline'));
  await f.notify();
  expect(row.get(id)).toBeDefined();
  await Promise.all([f.notify(), f.notify()]);
  expect(f.server.size).toBe(0);
  expect(row.get(id)).toBeUndefined();
  expect(f.spawn).toHaveBeenCalledOnce();
  expect(f.feed.head()).toBe(head);
  expect(opened).not.toHaveBeenCalled();
  expect(closed).toHaveBeenCalledOnce();
  expect(exited).not.toHaveBeenCalled();
});

it('L20 AC 20: a missing simulated target completes cleanup without acting on a longer name', async () => {
  const f = await lost();
  const { id } = f;
  await f.service.closeTerminal({ id }, owner);
  f.server.delete('koda-' + id);
  const other = 'koda-' + id + '-other';
  f.server.add(other);
  await f.replace();
  expect(f.server).toEqual(new Set([other]));
  expect(f.db.conn.prepare('select id from terminals where id=?').get(id)).toBeUndefined();
  expect(f.sessions.current(id)).toBeUndefined();
});

it('L20 AC 20: malformed deferred ids and mismatched host or target markers stay inert and private', async () => {
  const f = await lost();
  const { id, hostId } = f;
  await f.service.closeTerminal({ id }, owner);
  const wrong = f.ids.next('hst');
  const bad = 'trm_invalid';
  const update = f.db.conn.prepare('update terminals set id=?,host_id=?,tmux_session=?');
  const before = f.exec.mock.calls.length;
  for (const [key, host, marker] of [
    [bad, hostId, 'close:' + hostId + ':koda-' + bad],
    [id, hostId, 'close:' + wrong + ':koda-' + id],
    [id, hostId, 'close:' + hostId + ':koda-' + f.ids.next('trm')],
    [id, hostId, 'koda-' + id],
    [id, 'hst_local', 'close:hst_local:koda-' + id],
    [id, 'hst_invalid', 'close:hst_invalid:koda-' + id],
  ] as const) {
    update.run(key, host, marker);
    const restored = await f.reopen();
    await f.replace();
    await f.notify(host);
    expect(await restored.service.listTerminals({}, owner)).toEqual([]);
    expect(restored.current(key)).toBeUndefined();
  }
  expect(f.exec.mock.calls).toHaveLength(before);
  expect(f.server.size).toBe(1);
});

it('L20 AC 20: a real restore seal strips pending cleanup and never exposes or revives the deleted tab', async () => {
  const f = await lost();
  const { id } = f;
  await f.service.closeTerminal({ id }, owner);
  const layout = storageLayout(f.dir);
  f.db.conn.prepare('vacuum into ?').run(layout.next);
  await sealReplacement(layout, f, { source: 'restore', instanceId: f.ids.ulid(), sanitizers: [] });
  f.db.conn.prepare('attach database ? as restored').run(layout.next);
  expect(
    f.db.conn.prepare('select tmux_session from restored.terminals where id=?').pluck().get(id),
  ).toBeNull();
  f.db.conn.exec('replace into main.terminals select * from restored.terminals');
  f.db.conn.exec('detach database restored');
  const sessions = await f.reopen();
  await f.replace();
  expect(f.command('kill-session')).toHaveLength(0);
  expect(f.spawn).toHaveBeenCalledOnce();
  expect(f.server.size).toBe(1);
  expect(await sessions.service.listTerminals({}, owner)).toEqual([]);
  expect(sessions.current(id)).toBeUndefined();
  await expect(sessions.service.restartTerminal({ id }, owner)).rejects.toMatchObject({
    code: 'rpc.not_found',
  });
});

it('L20 AC 20: disconnected simulated tabs count toward the worktree limit until closed', async () => {
  const t = migratedTestDb();
  const f = hostFixture(t, projectFixture(t));
  const first = await f.start();
  for (let i = 1; i < 20; i++) await f.start();
  await expect(f.start()).rejects.toMatchObject({ code: 'terminal.limit' });
  f.link().abort();
  await f.service.closeTerminal({ id: first }, owner);
  await f.replace();
  await f.start();
  await expect(f.start()).rejects.toMatchObject({ code: 'terminal.limit' });
  expect(await f.service.listTerminals({}, owner)).toHaveLength(20);
  expect(f.server.size).toBe(20);
});

it('L20 AC 20: a reconnect during the last simulated checkpoint picks up the concurrent offline close', async () => {
  const t = migratedTestDb();
  const f = hostFixture(t, projectFixture(t));
  const id = await f.start();
  const checkpoint = deferred<{ seq: number; data: string }>();
  f.snapshot.mockReturnValueOnce(checkpoint.promise);
  f.link().abort();
  const closing = f.service.closeTerminal({ id }, owner);
  try {
    await vi.waitFor(() => expect(f.snapshot).toHaveBeenCalled());
    const reconnect = f.replace();
    await Promise.resolve();
    checkpoint.resolve({ seq: 1, data: 'last' });
    await Promise.all([closing, reconnect]);
    expect(f.server.size).toBe(0);
    expect(f.command('kill-session')).toHaveLength(1);
    expect(f.sessions.current(id)).toBeUndefined();
    expect(f.spawn).toHaveBeenCalledOnce();
  } finally {
    checkpoint.resolve({ seq: 1, data: 'last' });
  }
});

it('L20 AC 20: a delayed simulated startup cannot attach on an obsolete connection or leave its server session behind', async () => {
  const t = migratedTestDb();
  const f = hostFixture(t, projectFixture(t));
  const spawn = f.spawn.getMockImplementation();
  if (!spawn) throw new Error('Missing simulated PTY');
  const posted = deferred<void>(),
    ready = deferred<void>();
  f.spawn.mockImplementationOnce(async (...args) => {
    posted.resolve();
    await ready.promise;
    return spawn(...args);
  });
  const start = f.start();
  await posted.promise;
  f.link().abort();
  const reconnect = f.replace();
  ready.resolve();
  await expect(start).rejects.toMatchObject({ code: 'terminal.spawn_failed' });
  await reconnect;
  expect(f.server.size).toBe(0);
  expect(f.command('new-session')).toHaveLength(1);
  expect(f.command('kill-session')).toHaveLength(1);
  expect(f.sessions.activeCount()).toBe(0);
});
