import { PassThrough } from 'node:stream';
import { expect, it } from 'vitest';
import { FakeClock } from '../../kernel';
import type { ProcessHandle } from '../ports';
import { superviseRuntime } from './pipe';

async function beforeNextTurn(pending: Promise<unknown>) {
  const nextTurn = new Promise((resolve) => setImmediate(() => resolve('pending')));
  return Promise.race([pending.catch((reason: unknown) => reason), nextTurn]);
}

function peer() {
  const clock = new FakeClock();
  const abort = new AbortController();
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const frames: string[] = [];
  stdin.on('data', (bytes: Buffer) => frames.push(bytes.toString()));
  let end!: (result: Awaited<ProcessHandle['exited']>) => void;
  const exited = new Promise<Awaited<ProcessHandle['exited']>>((resolve) => {
    end = resolve;
  });
  const open = () => superviseRuntime({ stdin, stdout, stderr, exited }, clock, abort.signal);
  return { open, frames, end, clock, abort, stdin, stdout, stderr };
}

it('L05 AC 22, 37: validates a split identity, preserves binary payloads and keeps heartbeats after close', async () => {
  const p = peer();
  const ready = p.open();
  p.stderr.write('20');
  p.stderr.write('1 987654\nprivate diagnostic\n');
  const proc = await ready;
  expect(proc).toMatchObject({ pid: 201, pgid: 201, procStartTime: 987654 });
  const bytes = Buffer.alloc(3073, 255);
  bytes.set([0, 10, 36, 92, 13]);
  proc.write(bytes);
  expect(p.frames.map((line) => line.slice(0, 6))).toEqual(['D4096:', 'D0004:']);
  const decoded = p.frames.map((line) => Buffer.from(line.slice(6, -1), 'base64'));
  expect(Buffer.concat(decoded)).toEqual(bytes);
  proc.endInput();
  proc.endInput();
  expect(() => proc.write(Buffer.of(1))).toThrow(
    expect.objectContaining({ code: 'runtime.protocol_error' }),
  );
  p.clock.advance(4999);
  expect(p.frames.slice(2)).toEqual(['C0000\n']);
  p.clock.advance(5001);
  expect(p.frames.slice(2)).toEqual(['C0000\n', 'H0000\n', 'H0000\n']);
  p.stdout.end('only output');
  const out = [];
  for await (const chunk of proc.output) out.push(Buffer.from(chunk));
  expect(Buffer.concat(out).toString()).toBe('only output');
  p.end({ exitCode: 4, signal: null });
  expect(await proc.exited).toEqual({ exitCode: 4, signal: null });
  proc.kill();
  p.clock.advance(15000);
  expect(p.frames).toHaveLength(5);
  expect(p.clock.pendingTimers()).toBe(0);
});

it.each([
  '1 12\n',
  '-3 5\n',
  '3 -1\n',
  '4 2.3\n',
  '4 3 extra\n',
  '4 9007199254740992\n',
  '4 '.repeat(100),
  '4 5',
  '4 \xb1\n',
])('L05 AC 22: invalid or truncated identity closes only this channel (%#)', async (invalid) => {
  const p = peer();
  const ready = p.open();
  p.stderr.end(Buffer.from(invalid, 'latin1'));
  await expect(ready).rejects.toMatchObject({ code: 'runtime.protocol_error' });
  expect(p.stdin.destroyed).toBe(true);
  expect(p.clock.pendingTimers()).toBe(0);
  expect(p.frames).toEqual([]);
});

it('L05 AC 37: a slow preamble does not defer the first heartbeat beyond five seconds', async () => {
  const p = peer();
  const ready = p.open();
  p.clock.advance(4999);
  p.stderr.write('240 56\n');
  const proc = await ready;
  expect(p.frames).toEqual([]);
  p.clock.advance(1);
  expect(p.frames).toEqual(['H0000\n']);
  p.clock.advance(5000);
  expect(p.frames).toEqual(['H0000\n', 'H0000\n']);
  p.end({ exitCode: 0, signal: null });
  await proc.exited;
  expect(p.clock.pendingTimers()).toBe(0);
});

it('L05 AC 22: a missing preamble or cancelled opening cannot retain a live control pipe', async () => {
  const p = peer();
  const ready = p.open();
  p.clock.advance(5000);
  await expect(ready).rejects.toMatchObject({ code: 'runtime.start_timeout' });
  expect(p.stdin.destroyed).toBe(true);
  const q = peer();
  q.abort.abort();
  await expect(q.open()).rejects.toMatchObject({ code: 'runtime.killed' });
  expect(q.stdin.destroyed).toBe(true);
  expect(q.clock.pendingTimers()).toBe(0);
});

it('L05 AC 37: TERM and immediate kill are distinct idempotent requests with no remote PID input', async () => {
  const p = peer();
  const ready = p.open();
  p.stderr.write('240 56\n');
  const proc = await ready;
  proc.kill('SIGTERM');
  proc.kill('SIGTERM');
  p.clock.advance(5000);
  proc.kill('SIGKILL');
  proc.kill();
  p.abort.abort();
  p.clock.advance(10000);
  expect(p.frames).toEqual(['T0000\n', 'H0000\n', 'K0000\n']);
  p.end({ exitCode: null, signal: 'SIGKILL' });
  expect(await proc.exited).toEqual({ exitCode: null, signal: 'SIGKILL' });
  expect(p.clock.pendingTimers()).toBe(0);
});

it('L05 AC 37: aborting a connected caller sends one hard kill and a failed write cannot restart heartbeats', async () => {
  const p = peer();
  const ready = p.open();
  p.stderr.write('240 56\n');
  await ready;
  p.abort.abort();
  expect(p.frames).toEqual(['K0000\n']);
  expect(p.clock.pendingTimers()).toBe(0);
  const q = peer();
  const connected = q.open();
  q.stderr.write('241 57\n');
  await connected;
  q.stdin.emit('error', new Error('closed'));
  q.clock.advance(60000);
  expect(q.frames).toEqual([]);
  expect(q.clock.pendingTimers()).toBe(0);
  expect(q.stdin.destroyed).toBe(true);
});

it('L05 AC 22: a rejected channel cannot disclose diagnostics or retain a timer', async () => {
  let fail!: () => void;
  const exited = new Promise<never>((_, reject) => {
    fail = () => reject(new Error('untrusted diagnostic'));
  });
  const channel = {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exited,
  };
  const clock = new FakeClock();
  const ready = superviseRuntime(channel, clock, new AbortController().signal);
  channel.stderr.write('42 73\n');
  const proc = await ready;
  fail();
  const error = await proc.exited.catch((reason: unknown) => reason);
  expect(error).toMatchObject({ code: 'runtime.protocol_error' });
  expect(String(error)).not.toContain('untrusted diagnostic');
  expect(clock.pendingTimers()).toBe(0);
  expect(channel.stdin.destroyed).toBe(true);
});

it.each([
  ['a heartbeat', (_: ProcessHandle, clock: FakeClock) => clock.advance(5000)],
  ['a request to end', (proc: ProcessHandle) => proc.kill('SIGTERM')],
  ['a kill', (proc: ProcessHandle) => proc.kill()],
])(
  'L05 AC 22: a program that has ended keeps its exit code when %s comes before the code',
  async (_, late) => {
    const p = peer();
    const ready = p.open();
    p.stderr.write('201 987654\n');
    const proc = await ready;
    // The channel has closed. Its code comes when the output was read to its end.
    p.stdin.end();
    late(proc, p.clock);
    expect(() => proc.write(Buffer.of(1))).toThrow(
      expect.objectContaining({ code: 'runtime.protocol_error' }),
    );
    p.end({ exitCode: 3, signal: null });
    expect(await proc.exited).toEqual({ exitCode: 3, signal: null });
    expect(p.frames).toEqual([]);
    expect(p.clock.pendingTimers()).toBe(0);
  },
);

it('L05 AC 22: stalled control input fails closed before an unbounded queue can build', async () => {
  const p = peer();
  p.stdin.pause();
  const ready = p.open();
  p.stderr.write('240 56\n');
  const proc = await ready;
  const block = Buffer.alloc(1024 * 1024);
  expect(() => {
    for (let i = 0; i < 16; i++) proc.write(block);
  }).toThrow(expect.objectContaining({ code: 'runtime.protocol_error' }));
  expect(await beforeNextTurn(proc.exited)).toMatchObject({ code: 'runtime.protocol_error' });
  expect(p.stdin.destroyed).toBe(true);
  expect(p.clock.pendingTimers()).toBe(0);
});

it('L05 AC 22: an open channel that breaks without a remote status releases the handle', async () => {
  const p = peer();
  const ready = p.open();
  p.stderr.write('240 56\n');
  const proc = await ready;
  const output = beforeNextTurn(proc.output[Symbol.asyncIterator]().next());
  p.stderr.emit('error', new Error('untrusted diagnostic'));
  const observed = await beforeNextTurn(proc.exited);
  expect(observed).toMatchObject({ code: 'runtime.protocol_error' });
  expect(String(observed)).not.toContain('untrusted diagnostic');
  expect(await output).not.toBe('pending');
  expect(p.stdout.destroyed).toBe(true);
  expect(p.stderr.destroyed).toBe(true);
  expect(p.stdin.destroyed).toBe(true);
  expect(p.clock.pendingTimers()).toBe(0);
});

it('L05 AC 22: invalid channel exit status cannot add a remote diagnostic to the handle', async () => {
  const p = peer();
  const ready = p.open();
  p.stderr.write('240 56\n');
  const proc = await ready;
  p.end({ exitCode: 0, signal: 'untrusted diagnostic' });
  await expect(proc.exited).rejects.toMatchObject({ code: 'runtime.protocol_error' });
});
