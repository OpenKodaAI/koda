import { it, expect, vi } from 'vitest';
import { realClock } from '../kernel';
import { selectBaseEnvironment } from '@koda/contracts/security/child-env';
import { createDesktopPtyBridge } from '../api/pty';
import { servePty } from './pty-server';
import { tempDir } from '../kernel/testing';
import { MessageChannel } from 'node:worker_threads';

it('L20 AC 17, L20 AC 32, L20 AC 33: runs a real isolated PTY, resizes, drains and snapshots before exit', async () => {
  const tmp = tempDir();
  const { port1, port2 } = new MessageChannel();
  const bridge = createDesktopPtyBridge(realClock);
  bridge.attach(1, port1);
  servePty(realClock, port2, () => port2.close());
  try {
    const proc = await bridge.spawn({
      owner: 'terminal',
      command: process.execPath,
      args: [
        '-e',
        `process.stdin.once("data",()=>{console.log(["size",process.stdout.columns,process.stdout.rows,process.env.CODEX_HOME].join(" ")); process.exit(0)})`,
      ],
      env: {
        ...selectBaseEnvironment(
          { SystemRoot: process.env.SystemRoot, HOME: tmp.path },
          process.platform,
        ),
        CODEX_HOME: tmp.path,
        TERM: 'xterm-256color',
      },
      cwd: tmp.path,
      runId: null,
      stepId: null,
      stdin: 'pipe',
      sandboxed: false,
      pty: { cols: 80, rows: 24, term: 'xterm-256color' },
    });
    proc.pty?.resize({ cols: 96, rows: 30 });
    proc.write(Buffer.from('ok\r'));
    let output = '';
    for await (const bytes of proc.output) output += Buffer.from(bytes).toString();
    expect(output).toContain('size 96 30 ' + tmp.path);
    expect((await proc.exited).exitCode).toBe(0);
    expect((await proc.pty?.snapshot())?.data).toContain('size 96 30');
  } finally {
    bridge.close();
    tmp.cleanup();
  }
});
it('L20 AC 17: refuses stale host epochs and confined workspace requests', async () => {
  const bridge = createDesktopPtyBridge(realClock);
  const port = () => ({ postMessage: vi.fn(), on: vi.fn(), close: vi.fn() });
  const active = port(),
    stale = port();
  bridge.attach(2, active);
  bridge.attach(1, stale);
  expect(stale.close).toHaveBeenCalledOnce();
  expect(active.close).not.toHaveBeenCalled();
  await expect(
    bridge.spawn({
      owner: 'tool',
      command: 'x',
      args: [],
      env: {},
      cwd: '/',
      runId: null,
      stepId: null,
      stdin: 'pipe',
      sandboxed: true,
      pty: { cols: 80, rows: 24, term: 'xterm' },
    }),
  ).rejects.toMatchObject({ code: 'tool.invalid_input' });
  bridge.close();
});
import { intake } from '../kernel/terminal-intake';
import { FakeClock } from '../kernel';
it('L20 §8: coalesce a burst within its first frame and leave no idle timer', () => {
  const clock = new FakeClock(0);
  const frames: string[] = [];
  const source = intake(
    clock,
    { pause: vi.fn(), resume: vi.fn() },
    (data, parsed) => {
      frames.push(data);
      parsed();
    },
    () => true,
  );
  expect(clock.pendingTimers()).toBe(0);
  source.push('a');
  clock.advance(15);
  source.push('b');
  expect(frames).toEqual([]);
  expect(clock.pendingTimers()).toBe(1);
  clock.advance(1);
  expect(frames).toEqual(['ab']);
  source.ack(2);
  expect(clock.pendingTimers()).toBe(0);

  source.push('c');
  source.flush();
  expect(frames).toEqual(['ab', 'c']);
  expect(clock.pendingTimers()).toBe(0);
  source.push('d');
  source.dispose();
  expect(clock.pendingTimers()).toBe(0);
  clock.advance(16);
  expect(frames).toEqual(['ab', 'c']);
});

it('L20 AC 17, L27 AC 11: pauses at the producer and on unacknowledged output, splits only complete UTF-8', () => {
  const clock = new FakeClock(0);
  const pty = { pause: vi.fn(), resume: vi.fn() };
  const frames: string[] = [];
  const source = intake(
    clock,
    pty,
    (data, parsed) => {
      frames.push(data);
      parsed();
    },
    () => true,
  );
  const block = 'a'.repeat(65535) + '界';
  source.push(block);
  clock.advance(16);
  expect(frames).toEqual(['a'.repeat(65535), '界']);
  source.ack(Buffer.byteLength(block));
  for (let i = 0; i < 80; i++) {
    source.push('b'.repeat(65536));
    source.ack(65536);
  }
  expect(pty.pause).toHaveBeenCalledOnce();
  clock.advance(984);
  expect(pty.resume).toHaveBeenCalledOnce();
  for (let i = 0; i < 32; i++) source.push('z'.repeat(65536));
  expect(pty.pause).toHaveBeenCalledTimes(2);
  for (let i = 0; i < 32; i++) source.ack(65536);
  expect(pty.resume).toHaveBeenCalledTimes(2);
});
