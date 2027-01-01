import { it, expect, vi } from 'vitest';
import { migratedTestDb, projectFixture } from '../db/testing';
import { hostFixture } from '../../../test/fixtures/m6-terminal-host';
import { owner } from '../../../test/fixtures/m6-terminal-session';
import { phone, yes, denied } from '../../../test/fixtures/m6-terminal-remote';
import { deferred } from './bridge';

function fixture() {
  const t = migratedTestDb();
  return hostFixture(t, projectFixture(t));
}

it('L20 AC 20: simulated PTY end before link abort preserves the live server and refuses stale input', async () => {
  const f = fixture();
  const id = await f.start();
  const drain = deferred<{ seq: number; data: string }>();
  f.snapshot.mockImplementationOnce(() => drain.promise);
  f.children[0]?.finish(1);
  await vi.waitFor(() => expect(f.snapshot).toHaveBeenCalled());
  f.link().abort();
  const recovery = f.replace();
  expect(f.sessions.current(id)?.state).toBe('lost');
  expect(f.spawn).toHaveBeenCalledOnce();
  drain.resolve({ seq: 2, data: 'last frame' });
  await recovery;
  expect(f.sessions.current(id)).toMatchObject({ state: 'running', id });
  expect(f.spawn).toHaveBeenCalledTimes(2);
  expect(f.command('new-session')).toHaveLength(1);
});
it('L20 AC 20: an attach client exit without a signal checks the simulated server before publishing an exit', async () => {
  const f = fixture();
  const id = await f.start();
  const exited = vi.fn();
  f.domainBus.on('terminal.exited', exited);
  f.children[0]?.finish(1);
  await vi.waitFor(() => expect(f.sessions.current(id)?.state).toBe('lost'));
  expect(exited).not.toHaveBeenCalled();
  const offline = await f.service.attachTerminal({ id }, owner);
  expect((await offline.next()).value).toMatchObject({ type: 'snapshot' });
  expect((await offline.next()).value).toMatchObject({ type: 'end' });
  await offline.return?.();
  await f.notify();
  f.server.clear();
  f.children[1]?.finish(0);
  await vi.waitFor(() => expect(f.sessions.current(id)?.state).toBe('exited'));
  expect(exited).toHaveBeenCalledOnce();
  expect(f.sessions.current(id)?.exitCode).toBeNull();
  await f.service.restartTerminal({ id }, owner);
  expect(f.server).toEqual(new Set(['koda-' + id]));
  expect(f.command('new-session')).toHaveLength(2);
  await f.service.killTerminal({ id }, owner);
  expect(f.server.size).toBe(0);
  expect(f.sessions.current(id)?.state).toBe('exited');
});
it('L20 AC 20: a missing simulated server session exits on reconnect without recreating the shell', async () => {
  const f = fixture();
  const id = await f.start();
  f.link().abort();
  f.server.clear();
  await f.replace();
  await f.notify();
  expect(f.sessions.current(id)).toMatchObject({ id, state: 'exited', exitCode: null });
  expect(f.command('new-session')).toHaveLength(1);
  expect(f.spawn).toHaveBeenCalledOnce();
  expect(f.server.size).toBe(0);
});
it('L20 AC 20: replacing a simulated link retires pending approval and late old abort cannot stop the new PTY', async () => {
  const f = fixture();
  const id = await f.start();
  const old = f.link();
  const request = f.service.closeTerminal({ id }, phone);
  const rejected = expect(request).rejects.toMatchObject(denied);
  await f.replace();
  await rejected;
  old.abort();
  expect(f.latest().answer(yes)).toBe('closed');
  expect(f.sessions.current(id)).toMatchObject({
    state: 'running',
    generation: expect.any(Number),
  });
  expect(f.spawn).toHaveBeenCalledTimes(2);
  expect(f.server.size).toBe(1);
});
it('L20 AC 20: cancelling a simulated recovery during cwd verification never reattaches a deleted tab', async () => {
  const f = fixture();
  const id = await f.start();
  f.link().abort();
  const gate = deferred<string>();
  f.realpath.mockImplementationOnce(() => gate.promise);
  const recovery = f.replace();
  try {
    await vi.waitFor(() => expect(f.sessions.current(id)?.state).toBe('reattaching'));
    expect(() => f.service.resizeTerminal({ id, cols: 90, rows: 25 }, owner)).toThrowError(
      expect.objectContaining({ code: 'terminal.lost' }),
    );
    const first = f.service.closeTerminal({ id }, owner);
    const other = f.service.closeTerminal({ id }, owner);
    gate.resolve(f.tree.root);
    await Promise.all([first, Promise.resolve(other).catch(() => undefined), recovery]);
  } finally {
    gate.resolve(f.tree.root);
  }
  expect(f.sessions.current(id)).toBeUndefined();
  expect(f.spawn).toHaveBeenCalledOnce();
  expect(f.command('kill-session')).toHaveLength(1);
  expect(f.server.size).toBe(0);
});
it('L20 AC 20: recheck the workspace and simulated capability, preserving the lost tab on transient errors', async () => {
  const f = fixture();
  const id = await f.start();
  f.link().abort();
  await f.replace(false);
  f.tree.hostId = f.ids.next('hst');
  await f.replace(true);
  f.tree.hostId = f.hostId;
  f.realpath.mockResolvedValueOnce('/changed');
  await f.notify();
  expect(f.sessions.current(id)?.state).toBe('lost');
  expect(f.spawn).toHaveBeenCalledOnce();
  f.exec.mockRejectedValueOnce(new Error('probe unavailable'));
  await f.notify();
  expect(f.sessions.current(id)?.state).toBe('lost');
  await f.notify();
  expect(f.sessions.current(id)?.state).toBe('running');
  expect(f.spawn).toHaveBeenCalledTimes(2);
});
it('L20 AC 20: Core shutdown detaches the simulated client, then recovery requires a fresh grant', async () => {
  const f = fixture();
  const id = await f.start();
  const send = f.send(id);
  f.latest().answer(yes);
  await send;
  const sessions = await f.reopen();
  expect(sessions.current(id)?.state).toBe('lost');
  expect(sessions.current(id)?.remoteInput).toBeUndefined();
  await f.replace();
  expect(sessions.current(id)?.state).toBe('running');
  const retry = sessions.service.writeTerminal({ id, data: 'new' }, phone);
  expect(f.requests).toHaveLength(2);
  f.latest().answer(yes);
  await retry;
  expect(f.command('new-session')).toHaveLength(1);
  expect(f.spawn).toHaveBeenCalledTimes(2);
});
it('L20 AC 20: simulated startup failure cleans up only a successfully created session', async () => {
  const f = fixture();
  vi.spyOn(f.server, 'has').mockReturnValueOnce(true);
  await expect(f.start()).rejects.toMatchObject({ code: 'terminal.spawn_failed' });
  expect(f.command('kill-session')).toHaveLength(0);
  expect(f.spawn).not.toHaveBeenCalled();
  f.spawn.mockRejectedValueOnce(new Error('attach failed'));
  await expect(f.start()).rejects.toMatchObject({ code: 'terminal.spawn_failed' });
  expect(f.command('kill-session')).toHaveLength(1);
  expect(f.server.size).toBe(0);
  expect((await f.service.listTerminals({}, owner)).map((row) => row.state)).toEqual([
    'exited',
    'exited',
  ]);
});
it('L20 AC 20: a disconnected simulated link during preparation never falls back to the local shell', async () => {
  const f = fixture();
  const gate = deferred<string>();
  f.realpath.mockImplementationOnce(() => gate.promise);
  const started = f.start();
  await vi.waitFor(() => expect(f.realpath).toHaveBeenCalled());
  f.link().abort();
  await f.replace();
  gate.resolve(f.tree.root);
  await expect(started).rejects.toMatchObject({ code: 'core.no_host' });
  expect(f.spawn).not.toHaveBeenCalled();
  expect(f.exec).not.toHaveBeenCalled();
});

it('L20 AC 20: late close approval for a lost tab cannot reach its reattached simulated PTY', async () => {
  const f = fixture();
  const id = await f.start();
  f.link().abort();
  const request = f.service.closeTerminal({ id }, phone);
  const rejected = expect(request).rejects.toMatchObject(denied);
  await f.replace();
  await rejected;
  expect(f.latest().answer(yes)).toBe('closed');
  expect(f.sessions.current(id)?.state).toBe('running');
  expect(f.server.size).toBe(1);
});
it('L20 AC 20: a simulated host connection cannot target the well-known local identity', async () => {
  const f = fixture();
  f.tree.hostId = 'hst_local';
  await expect(f.start()).rejects.toMatchObject({ code: 'core.no_host' });
  expect(f.spawn).not.toHaveBeenCalled();
  expect(f.exec).not.toHaveBeenCalled();
});

it('L20 AC 20: a simulated host never turns sign-in or project scripts into persistent user sessions', async () => {
  const f = fixture();
  const login = await f.sessions.spawnForSignIn({
    argv: ['cli', 'login'],
    cwd: f.tree.root,
    env: {},
    hostId: f.hostId,
  });
  expect(f.spawn.mock.calls[0]?.[0]).toEqual(['cli', 'login']);
  f.children[0]?.finish(0);
  expect(await login.exited).toBe(0);
  expect(f.put).not.toHaveBeenCalled();
  for (const kind of ['setup', 'archive'] as const) {
    const work = f.sessions.runScript({
      kind,
      commands: ['test-script'],
      signal: f.link().signal,
      worktreeId: f.tree.worktreeId,
    });
    await vi.waitFor(() => expect(f.children).toHaveLength(kind === 'setup' ? 2 : 3));
    f.children.at(-1)?.finish(0);
    expect((await work).exitCode).toBe(0);
  }
  expect(f.exec).not.toHaveBeenCalled();
  expect(f.server.size).toBe(0);
});

it('L20 AC 20: an empty host identity cannot silently redirect a project to a local shell', async () => {
  const f = fixture();
  f.tree.hostId = '';
  await expect(f.start()).rejects.toMatchObject({ code: 'core.no_host' });
  expect(f.spawn).not.toHaveBeenCalled();
  expect(f.exec).not.toHaveBeenCalled();
});
it('L20 AC 20: replacing the host signal aborts an outstanding simulated attach without waiting for the old link', async () => {
  const f = fixture();
  const id = await f.start();
  f.link().abort();
  const posted = deferred<AbortSignal>();
  const blocked = deferred<never>();
  f.spawn.mockImplementationOnce(async (_args, { signal }) => {
    posted.resolve(signal);
    return blocked.promise;
  });
  const first = f.replace();
  const signal = await posted.promise;
  const next = f.replace();
  try {
    expect(signal.aborted).toBe(true);
  } finally {
    blocked.reject(new Error('old client retired'));
    await Promise.all([first, next]);
  }
  expect(f.sessions.current(id)?.state).toBe('running');
  expect(f.command('new-session')).toHaveLength(1);
  expect(f.spawn).toHaveBeenCalledTimes(3);
});
