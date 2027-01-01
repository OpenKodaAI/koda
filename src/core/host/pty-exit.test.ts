import { MessageChannel } from 'node:worker_threads';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { selectBaseEnvironment } from '@koda/contracts/security/child-env';
import { createDesktopPtyBridge } from '../api/pty';
import { FakeClock, realClock } from '../kernel';
import { tempDir } from '../kernel/testing';
import { intake } from '../kernel/terminal-intake';
import { servePty } from './pty-server';

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
function host() {
  const tmp = tempDir();
  const { port1, port2 } = new MessageChannel();
  const bridge = createDesktopPtyBridge(realClock);
  bridge.attach(1, port1);
  servePty(realClock, port2, () => port2.close());
  onTestFinished(() => {
    bridge.close();
    tmp.cleanup();
  });
  const spawn = (command: string, args: string[]) =>
    bridge.spawn({
      owner: 'terminal',
      command,
      args,
      env: {
        ...selectBaseEnvironment({ HOME: tmp.path, PATH: process.env.PATH }, process.platform),
        TERM: 'xterm-256color',
      },
      cwd: tmp.path,
      runId: null,
      stepId: null,
      stdin: 'pipe',
      sandboxed: false,
      pty: { cols: 80, rows: 24, term: 'xterm-256color' },
    });
  return { bridge, spawn };
}

describe.skipIf(process.platform === 'win32')('L20 §5.13: the end of a real terminal', () => {
  it('R4080: delivers the last output of a process that exits while a slow client holds the PTY', async () => {
    const proc = await host().spawn('/bin/sh', ['-c', 'sleep 0.3; echo FINAL-LINE']);
    proc.pty?.pause();
    let output = '';
    for await (const bytes of proc.output) output += Buffer.from(bytes).toString();
    expect(output).toContain('FINAL-LINE');
    expect((await proc.exited).exitCode).toBe(0);
    expect((await proc.pty?.snapshot())?.data).toContain('FINAL-LINE');
  });

  // The end of the stream overtook the last output in about one of nine such commands.
  it('R4080: delivers the last line of every short command', async () => {
    const { spawn } = host();
    async function command() {
      const proc = await spawn('/bin/sh', [
        '-c',
        `stty -onlcr; yes ${'x'.repeat(63)} | head -c 20000; echo; echo TAIL-MARK`,
      ]);
      let total = 0;
      for await (const bytes of proc.output) total += bytes.length;
      return total;
    }
    const totals = new Set<number>();
    for (let round = 0; round < 12; round++)
      for (const total of await Promise.all(Array.from({ length: 5 }, command))) totals.add(total);
    expect([...totals]).toEqual([20000 + '\nTAIL-MARK\n'.length]);
  });

  it('R4080: delivers every byte of a burst that ends just above the read limit', async () => {
    const proc = await host().spawn('/bin/sh', [
      '-c',
      `stty -onlcr; yes ${'x'.repeat(63)} | head -c 5244000; echo; echo TAIL-MARK`,
    ]);
    let total = 0;
    let tail = '';
    for await (const bytes of proc.output) {
      total += bytes.length;
      tail = (tail + Buffer.from(bytes).toString()).slice(-64);
    }
    expect((await proc.exited).exitCode).toBe(0);
    expect(tail).toContain('TAIL-MARK');
    expect(total).toBe(5244000 + '\nTAIL-MARK\n'.length);
  });

  it.each(['kill', 'host close'])(
    'R4081: %s also ends the background jobs of the shell',
    async (kind) => {
      const { bridge, spawn } = host();
      const proc = await spawn('/bin/bash', ['--norc', '--noprofile', '-i']);
      proc.write(Buffer.from('sleep 300 & echo "JOB=$!="\r'));
      let job = 0;
      const reading = (async () => {
        let output = '';
        for await (const bytes of proc.output) {
          output += Buffer.from(bytes).toString();
          job ||= Number(/JOB=(\d+)=/.exec(output)?.[1] ?? 0);
        }
      })();
      onTestFinished(() => {
        if (job && alive(job)) process.kill(job, 'SIGKILL');
      });
      await vi.waitFor(() => expect(job).toBeGreaterThan(0), 5000);
      if (kind === 'kill') proc.kill('SIGKILL');
      else bridge.close();
      await vi.waitFor(() => expect(alive(job)).toBe(false), 5000);
      await proc.exited;
      await reading;
    },
  );
});

it('R4080: only the end of the process lifts a pause that nobody acknowledged', () => {
  const clock = new FakeClock(0);
  const pty = { pause: vi.fn(), resume: vi.fn() };
  let running = true;
  const source = intake(
    clock,
    pty,
    (_, parsed) => parsed(),
    () => running,
  );
  source.hold(true);
  clock.advance(5000);
  expect(pty.pause).toHaveBeenCalledOnce();
  expect(pty.resume).not.toHaveBeenCalled();
  running = false;
  clock.advance(100);
  expect(pty.resume).toHaveBeenCalledOnce();
  source.hold(true);
  source.push('z'.repeat(6 * 1024 * 1024));
  source.flush();
  expect(pty.pause).toHaveBeenCalledOnce();
  source.dispose();
  expect(clock.pendingTimers()).toBe(0);
});
