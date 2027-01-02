import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  readdirSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { spawn as openTerminal } from 'node-pty';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeClock, realClock } from '../../src/core/kernel';
import { tempDir } from '../../src/core/kernel/testing';
import { createProcInfo } from '../../src/core/processes';
import { superviseRuntime } from '../../src/core/workspace/streaming/pipe';
import { program, windows } from './program';

const HOOK = windows ? '' : program('koda-hook');
const info = createProcInfo();
const waited = (ms: number) => new Promise<void>((done) => void realClock.setTimer(ms, done));

let dir: ReturnType<typeof tempDir>;
const ends: (() => void)[] = [];
beforeEach(() => {
  dir = tempDir('koda-supervise-');
});
afterEach(() => {
  for (const end of ends.splice(0)) end();
  dir.cleanup();
});

/** As sshd starts it: its own session, three pipes. */
function start(script: string, options: string[] = []) {
  const child = spawn(HOOK, ['supervise', ...options, '--', '/bin/sh', '-c', script], {
    cwd: dir.path,
    detached: true,
    stdio: 'pipe',
  });
  ends.push(() => child.kill('SIGKILL'));
  child.stdin.on('error', () => undefined);
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  child.stdout.on('data', (part: Buffer) => out.push(part));
  child.stderr.on('data', (part: Buffer) => err.push(part));
  const exited = new Promise<number | null>((done) => child.once('close', (code) => done(code)));
  const text = (parts: Buffer[]) => Buffer.concat(parts).toString('latin1');
  return {
    child,
    exited,
    out: () => text(out),
    err: () => text(err),
    send: (frames: string) => child.stdin.write(frames),
    /** The group and its start time from the first line. */
    async identity() {
      await vi.waitFor(() => expect(text(err)).toContain('\n'), { timeout: 4000 });
      const [pid = 0, at] = (text(err).split('\n')[0] ?? '').split(' ').map(Number);
      return { pid, at };
    },
  };
}
const data = (text: string | Buffer) => {
  const body = Buffer.from(text).toString('base64');
  return `D${String(body.length).padStart(4, '0')}:${body}\n`;
};
const noted = (name: string) =>
  vi.waitFor(() => Number(readFileSync(join(dir.path, name), 'utf8') || 'none') || fail(), {
    timeout: 4000,
  });
const fail = (): never => {
  throw new Error('not yet');
};
/** The stamp is looked at once a second, and a program that was asked to end has two more. */
const gone = (pid: number) =>
  vi.waitFor(() => expect(info.pidAlive(pid)).toBe(false), { timeout: 10_000 });
/**
 * A child in a session of its own. Only Linux hands it over to the helper when its parent has ended,
 * so on a Mac the child stays in the group (L24b §5.13).
 */
const APART = process.platform === 'linux' ? 'setsid ' : '';
/** Ignores a request to end, and so does the child apart. */
const STUBBORN = `trap '' TERM HUP; ${APART}sh -c 'trap "" TERM HUP; echo $$ > far; sleep 60' & echo $$ > near; sleep 60 & wait; wait; sleep 60`;

describe.skipIf(windows)('koda-hook supervise', () => {
  it('names the group, carries every byte and gives the code of the program', async () => {
    const run = start('echo diagnostic >&2; cat; exit 7');
    const { pid, at } = await run.identity();
    expect(at).toBe(info.startTime(pid));
    expect(pid).not.toBe(run.child.pid);
    const bytes = Buffer.concat([Buffer.alloc(3000, 0xff), Buffer.from('\0\n$(touch x)\r')]);
    // Frames come in any pieces.
    for (const part of (data(bytes) + 'H0000\n' + data('a') + data('ab')).match(/[^]{1,1000}/g) ??
      [])
      run.send(part);
    run.send('C0');
    await waited(50);
    run.send('000\n');
    expect(await run.exited).toBe(7);
    expect(run.out()).toBe(bytes.toString('latin1') + 'aab');
    expect(run.err()).toBe(`${pid} ${at}\ndiagnostic\n`);
    expect(readdirSync(dir.path)).toEqual([]);
  });

  it('L05 AC 22: is read by the same code as the shell supervisor', async () => {
    const { child } = start('cat; exit 3');
    const exited = new Promise<{ exitCode: number | null; signal: string | null }>((done) =>
      child.once('exit', (exitCode, signal) => done({ exitCode, signal })),
    );
    child.stderr.removeAllListeners('data');
    child.stdout.removeAllListeners('data');
    const { stdin, stdout, stderr } = child;
    const clock = new FakeClock();
    const signal = new AbortController().signal;
    const handle = await superviseRuntime({ stdin, stdout, stderr, exited }, clock, signal);
    const bytes = Buffer.alloc(200_000, 0x80);
    handle.write(bytes);
    handle.endInput();
    const parts: Uint8Array[] = [];
    for await (const part of handle.output) parts.push(part);
    expect(Buffer.concat(parts).equals(bytes)).toBe(true);
    expect(await handle.exited).toEqual({ exitCode: 3, signal: null });
  });

  it.each([
    ['exit 0', 0],
    ['kill -TERM $$', 143],
    ['/no/such/program', 127],
  ])('answers %j with %i', async (script, code) => {
    expect(await start(script).exited).toBe(code);
  });

  it('says when there is no such program', async () => {
    const child = spawn(HOOK, ['supervise', '--', 'no-such-program'], { stdio: 'pipe' });
    expect(await new Promise((done) => child.once('exit', done))).toBe(127);
  });

  it.each(['end of input', 'SIGHUP', 'SIGTERM', 'K0000', 'a bad frame'])(
    'L24b §5.6: after %s nothing of it is left, also what left its group',
    async (reason) => {
      const run = start(STUBBORN);
      const [near, far] = [await noted('near'), await noted('far')];
      const began = realClock.now();
      if (reason === 'end of input') run.child.stdin.end();
      else if (reason === 'K0000') run.send('K0000\n');
      else if (reason === 'a bad frame') run.send('X0000\n');
      else run.child.kill(reason as NodeJS.Signals);
      expect(await run.exited).toBe(125);
      expect(realClock.now() - began).toBeLessThan(5000);
      await gone(near);
      await gone(far);
    },
  );

  it('ends what the program left behind when it was done', async () => {
    const run = start(`${APART}sleep 60 & echo $! > near; exit 8`);
    const near = await noted('near');
    expect(await run.exited).toBe(8);
    await gone(near);
  });

  it('asks the group to end and lets it finish', async () => {
    const run = start("trap 'echo asked; exit 4' TERM; echo ready; while :; do sleep 0.05; done");
    await vi.waitFor(() => expect(run.out()).toBe('ready\n'));
    run.send('T0000\n');
    expect(await run.exited).toBe(4);
    expect(run.out()).toBe('ready\nasked\n');
  });

  it.each([
    'K0001\n',
    'D4097:',
    'D0000:\n',
    'D0003:AAA\n',
    'D0004:W=AA\n',
    'D0004:AB==\n',
    'D0004:AAB=\n',
    'D0004:AA==x',
    'D0004:====\n',
    'H0000\0\n',
    'C0000\nD0004:AA==\n',
    'C0000\nC0000\n',
    'h0000\n',
    '\n\n\n\n\n\n',
  ])('refuses the frame %j', async (frame) => {
    const run = start('sleep 60');
    await run.identity();
    run.send(frame);
    expect(await run.exited).toBe(125);
  });

  it('goes on when the program closes its input', async () => {
    const run = start('exec <&-; sleep 0.3; echo done');
    await run.identity();
    for (let i = 0; i < 40; i++) run.send(data(Buffer.alloc(3000)));
    expect(await run.exited).toBe(0);
    expect(run.out()).toBe('done\n');
  });

  it('L24b §5.6: ends within 15 seconds of silence, also with a full pipe', async () => {
    const [full, busy] = [start('sleep 60'), start('sleep 60')];
    await full.identity();
    const began = realClock.now();
    for (let i = 0; i < 100; i++) full.send(data(Buffer.alloc(3000)));
    // Data alone is no sign of life.
    const talk = setInterval(() => busy.send(data('x')), 500);
    ends.push(() => clearInterval(talk));
    expect(await Promise.all([full.exited, busy.exited])).toEqual([143, 143]);
    expect(realClock.now() - began).toBeGreaterThan(9000);
    expect(realClock.now() - began).toBeLessThan(15000);
  }, 60_000);

  it('stays while the heart beats and holds no more than 16 MiB', async () => {
    const run = start('sleep 60');
    await run.identity();
    const beat = setInterval(() => run.send('H0000\n'), 5000);
    ends.push(() => clearInterval(beat));
    await waited(12000);
    expect(run.child.exitCode).toBe(null);
    const block = data(Buffer.alloc(3072)).repeat(256);
    for (let i = 0; i < 24; i++) run.send(block);
    expect(await run.exited).toBe(125);
  }, 60_000);

  it('takes the folder of the call with it and follows no link', async () => {
    const call = join(dir.path, 'call');
    const kept = join(dir.path, 'kept');
    for (const folder of [call, kept]) mkdirSync(folder);
    writeFileSync(join(kept, 'mine'), '');
    writeFileSync(join(call, 'secret'), 'x');
    symlinkSync(kept, join(call, 'link'));
    expect(await start('exit 0', ['--remove', call]).exited).toBe(0);
    expect(existsSync(call)).toBe(false);
    symlinkSync(kept, call);
    expect(await start('exit 0', ['--remove', call]).exited).toBe(0);
    expect(readdirSync(kept)).toEqual(['mine']);
  });

  it.each([
    [[]],
    [['--']],
    [['--stamp', '/tmp/x', '--', 'true']],
    [['--remove', 'relative', '--', 'true']],
    [['--remove', '/a', '--remove', '/b', '--', 'true']],
    [['--other', '/a', '--', 'true']],
    [['/bin/true']],
  ])('refuses %j', async (args) => {
    const child = spawn(HOOK, ['supervise', ...args], { stdio: 'pipe' });
    expect(await new Promise((done) => child.once('exit', done))).toBe(2);
  });
});

describe.skipIf(windows)('koda-hook supervise on a terminal', () => {
  const stamp = () => join(dir.path, 'p.hb');
  const identity = () => join(dir.path, 'p.pid');
  function terminal(script: string) {
    writeFileSync(stamp(), '');
    const options = ['--stamp', stamp(), '--identity', identity()];
    const pty = openTerminal(HOOK, ['supervise', ...options, '--', '/bin/sh', '-c', script], {
      cwd: dir.path,
      cols: 91,
      rows: 23,
    });
    ends.push(() => pty.kill('SIGKILL'));
    let seen = '';
    pty.onData((text) => (seen += text));
    const exited = new Promise<number>((done) => pty.onExit(({ exitCode }) => done(exitCode)));
    return { pty, exited, seen: () => seen };
  }

  it('gives the program the terminal, its size and its keys', async () => {
    const run = terminal(
      "trap 'echo stopped; exit 5' INT; stty size; while :; do sleep 0.05; done",
    );
    await vi.waitFor(() => expect(run.seen()).toBe('23 91\r\n'), { timeout: 4000 });
    const [pid = 0, at] = readFileSync(identity(), 'utf8').trim().split(' ').map(Number);
    expect(at).toBe(info.startTime(pid));
    expect(statSync(identity()).mode & 0o777).toBe(0o600);
    run.pty.write('\u0003');
    expect(await run.exited).toBe(5);
    expect(run.seen()).toBe('23 91\r\n^Cstopped\r\n');
  });

  it('L24b §5.6: ends when the terminal hangs up', async () => {
    const run = terminal(STUBBORN);
    const [near, far] = [await noted('near'), await noted('far')];
    run.pty.kill('SIGHUP');
    await gone(near);
    await gone(far);
  });

  it('L24b §5.6: ends within 15 seconds once nobody touches the stamp', async () => {
    const run = terminal('sleep 60');
    await waited(5000);
    const now = realClock.now() / 1000;
    utimesSync(stamp(), now, now);
    const began = realClock.now();
    await run.exited;
    expect(realClock.now() - began).toBeGreaterThan(9000);
    expect(realClock.now() - began).toBeLessThan(15000);
  }, 60_000);

  it('L24b §5.6: ends a program that ignores every request once its stamp is gone', async () => {
    const run = terminal(STUBBORN);
    const [near, far] = [await noted('near'), await noted('far')];
    rmSync(stamp());
    await gone(near);
    await gone(far);
    await run.exited;
  });

  it('starts nothing when somebody has already written its name', async () => {
    writeFileSync(identity(), '1 1\n');
    expect(await terminal('touch unexpected').exited).toBe(125);
    expect(existsSync(join(dir.path, 'unexpected'))).toBe(false);
  });
});
