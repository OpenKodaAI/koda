import { EventEmitter } from 'node:events';
import type * as NodeModule from 'node:module';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createDesktopPtyBridge } from '../api/pty';
import { testKernel } from '../kernel/testing';
import { servePty } from './pty-server';

const spawn = vi.hoisted(() => vi.fn());
vi.mock('node:module', async (original) => {
  const mod = await original<typeof NodeModule>();
  return {
    ...mod,
    createRequire(path: string) {
      const load = mod.createRequire(path);
      return (name: string) => (name === 'node-pty' ? { spawn } : load(name));
    },
  };
});

function pair() {
  const { clock } = testKernel();
  const bridge = createDesktopPtyBridge(clock);
  const client = new EventEmitter();
  const host = new EventEmitter();
  const closed = vi.fn();
  const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
  bridge.attach(
    1,
    Object.assign(client, {
      postMessage: (message: unknown) => host.emit('message', message),
      close: () => host.emit('close'),
    }),
  );
  servePty(
    clock,
    Object.assign(host, {
      postMessage: (message: unknown) => client.emit('message', message),
      close: () => client.emit('close'),
    }),
    closed,
  );
  onTestFinished(() => {
    bridge.close();
    kill.mockRestore();
    spawn.mockReset();
  });
  async function open() {
    const events = new EventEmitter();
    const native = {
      pid: 41,
      resize: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      kill: vi.fn(),
      onData: (fn: (text: string) => void) => events.on('data', fn),
      onExit: (fn: () => void) => events.on('exit', fn),
    };
    spawn.mockReturnValueOnce(native);
    const proc = await bridge.spawn({
      owner: 'terminal',
      runId: null,
      stepId: null,
      command: 'fixture',
      args: [],
      env: {},
      cwd: '/fixture',
      stdin: 'pipe',
      sandboxed: false,
      pty: { cols: 80, rows: 24, term: 'xterm' },
    });
    return { events, native, proc };
  }
  return { open, closed };
}

it('L20 AC 32: a late ConPTY resize cannot discard the exit status or the parser drain', async () => {
  const { open } = pair();
  const { events, native, proc } = await open();
  events.emit('data', 'setup ');
  native.resize.mockImplementationOnce(() => {
    throw new Error('Cannot resize a pty that has already exited');
  });
  proc.pty?.resize({ cols: 90, rows: 30 });
  events.emit('data', 'complete');
  events.emit('exit', { exitCode: 0 });
  const chunks = [];
  for await (const bytes of proc.output) chunks.push(Buffer.from(bytes));
  expect(await proc.exited).toMatchObject({ exitCode: 0 });
  expect(Buffer.concat(chunks).toString()).toBe('setup complete');
  expect((await proc.pty?.snapshot())?.data).toContain('setup complete');
  expect(native.kill).not.toHaveBeenCalled();
});

it('L20 AC 32: an unrelated native resize failure still releases the affected PTY', async () => {
  const { open, closed } = pair();
  const { native, proc } = await open();
  native.resize.mockImplementationOnce(() => {
    throw new Error('invalid dimensions');
  });
  proc.pty?.resize({ cols: 90, rows: 30 });
  expect(await proc.exited).toMatchObject({ exitCode: null });
  expect(native.kill).toHaveBeenCalledOnce();
  expect(closed).not.toHaveBeenCalled();
});

it('L20 AC 32: an absent native exit code leaves a sibling attached', async () => {
  const { open, closed } = pair();
  const first = await open();
  const second = await open();
  first.events.emit('exit', {});
  expect(await first.proc.exited).toMatchObject({ exitCode: null });
  expect(closed).not.toHaveBeenCalled();
  second.events.emit('data', 'still running');
  expect((await second.proc.pty?.snapshot())?.data).toContain('still running');
  second.events.emit('exit', { exitCode: 7 });
  expect(await second.proc.exited).toMatchObject({ exitCode: 7 });
});
