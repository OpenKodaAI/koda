import { it, expect, vi } from 'vitest';
import { migratedTestDb, projectFixture } from '../db/testing';
import { hostFixture } from '../../../test/fixtures/m6-terminal-host';
import { owner } from '../../../test/fixtures/m6-terminal-session';
import { deviceId, tablet, denied, size, yes } from '../../../test/fixtures/m6-terminal-remote';

function fixture(capability: boolean | 'unbound' = true) {
  const t = migratedTestDb();
  return hostFixture(t, projectFixture(t), capability);
}
it('L20 AC 20: a simulated host workspace alone cannot launch an interactive user shell', async () => {
  const f = fixture('unbound');
  await expect(f.start()).rejects.toMatchObject({ code: 'core.no_host' });
  expect(f.exec).not.toHaveBeenCalled();
  expect(f.spawn).not.toHaveBeenCalled();
  expect(await f.service.listTerminals({}, owner)).toEqual([]);
});
it('L20 AC 20: a simulated tmux server keeps one session across a lost PTY and a fresh snapshot', async () => {
  const f = fixture();
  const id = await f.start();
  const name = 'koda-' + id;
  expect(f.server).toEqual(new Set([name]));
  expect(f.exec).toHaveBeenCalledWith(
    'tmux',
    [
      ...['new-session', '-d', '-s', name, '-x', '80', '-y', '24'],
      ...[';', 'set-option', '-t', '=' + name + ':', 'status', 'off'],
    ],
    expect.objectContaining({
      cwd: f.tree.root,
      env: { TERM: 'xterm-256color' },
      owner: 'terminal',
    }),
  );
  expect(f.spawn.mock.calls[0]?.[0]).toEqual(['tmux', '-u', 'attach-session', '-t', '=' + name]);
  const reader = await f.service.attachTerminal({ id }, owner);
  expect((await reader.next()).value).toMatchObject({ type: 'snapshot' });
  const write = f.send(id);
  f.latest().answer(yes);
  await write;
  const pending = f.send(id, tablet);
  f.link().abort();
  expect(f.input().grantFor(deviceId, id)).toBeNull();
  expect(f.latest().answer(yes)).toBe('closed');
  await expect(pending).rejects.toMatchObject(denied);
  expect(f.sessions.current(id)?.state).toBe('lost');
  expect(() => f.send(id)).toThrowError(expect.objectContaining({ code: 'terminal.lost' }));
  expect((await reader.next()).value).toEqual({ type: 'end', reason: 'completed' });
  await reader.return?.();
  await f.notify(f.ids.next('hst'));
  expect(f.sessions.current(id)?.state).toBe('lost');
  await Promise.all([f.replace(), f.notify(), f.notify()]);
  expect(f.command('new-session')).toHaveLength(1);
  expect(f.spawn).toHaveBeenCalledTimes(2);
  expect(f.spawn.mock.calls[1]?.[0]).toEqual(['tmux', '-u', 'attach-session', '-t', '=' + name]);
  expect(f.sessions.current(id)).toMatchObject({
    id,
    state: 'running',
    generation: expect.any(Number),
  });
  const next = await f.service.attachTerminal({ id, after: 0 }, owner);
  expect((await next.next()).value).toMatchObject({ type: 'snapshot' });
  await next.return?.();
  const resumed = f.send(id);
  expect(f.requests).toHaveLength(3);
  f.latest().answer(yes);
  await resumed;
  await f.service.closeTerminal({ id }, owner);
  expect(f.server.size).toBe(0);
  expect(f.sessions.current(id)).toBeUndefined();
});
it('L20 AC 20: without tmux a lost simulated POSIX link saves the screen and exits without replay', async () => {
  const f = fixture(false);
  const id = await f.start();
  expect(f.spawn.mock.calls[0]?.[0]).toEqual(['/bin/sh', '-l']);
  f.link().abort();
  await vi.waitFor(
    () => expect(f.sessions.current(id)).toMatchObject({ state: 'exited', exitCode: null }),
    { timeout: 500 },
  );
  expect(f.put).toHaveBeenCalledOnce();
  await f.replace(true);
  expect(f.exec).not.toHaveBeenCalled();
  expect(f.spawn).toHaveBeenCalledOnce();
});

it('L20 AC 20: stop accepting input before an online simulated termination waits on its control command', async () => {
  const f = fixture();
  const id = await f.start();
  const closing = f.service.closeTerminal({ id }, owner);
  expect(() => f.service.writeTerminal({ id, data: 'new' }, owner)).toThrow();
  await closing;
  expect(f.write).not.toHaveBeenCalled();
  expect(f.server.size).toBe(0);
});
it('L20 AC 20: an unexpected simulated tmux status leaves the tab recoverable', async () => {
  const f = fixture();
  const id = await f.start();
  f.link().abort();
  const exec = f.exec.getMockImplementation();
  if (!exec) throw new Error('Missing simulated workspace');
  f.exec.mockImplementationOnce(async (...args) => ({
    ...(await exec(...args)),
    exited: Promise.resolve({ exitCode: 127, signal: null }),
  }));
  await f.replace();
  expect(f.sessions.current(id)?.state).toBe('lost');
  expect(f.spawn).toHaveBeenCalledOnce();
  await f.notify();
  expect(f.sessions.current(id)?.state).toBe('running');
  expect(f.spawn).toHaveBeenCalledTimes(2);
});

it('L22 AC 27: counts the live terminals of this computer and of its hosts', async () => {
  const f = fixture();
  const local = () => f.service.createTerminal(size, owner);
  await local();
  await local();
  await f.start();
  expect(f.sessions.activeCount()).toBe(3);
  const exited = vi.fn();
  f.domainBus.on('terminal.exited', exited);
  f.children[0]?.finish(0);
  await expect.poll(() => exited.mock.calls.length).toBe(1);
  expect(f.sessions.activeCount()).toBe(2);
});
