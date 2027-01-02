import { chmodSync, linkSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough, Readable, Writable } from 'node:stream';
import { expect, it, onTestFinished, vi } from 'vitest';
import { HELPER_CASES, UNANSWERED } from '../../../../test/fixtures/runtime-helper';
import { tempDir, testKernel } from '../../kernel/testing';
import { listenRuntimeBridge } from '../../provider-net';
import { runRuntimeHelper } from './helper';

const hook = (permissionDecision: string) =>
  JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision } });
const rpc = JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} });
const input = '{"jsonrpc":"2.0","id":1,"method":"ping"}\n';

async function peer() {
  const { clock, ids } = testKernel();
  const dir = tempDir();
  onTestFinished(dir.cleanup);
  const handle = vi.fn(async (path: string, _value?: unknown, _signal?: AbortSignal) =>
    path === '/mcp' ? rpc : hook('allow'),
  );
  let next = 1;
  const random = (n: number) => Buffer.alloc(n, next++);
  const listener = await listenRuntimeBridge({
    clock,
    random,
    processId: ids.ulid(),
    helper: true,
    handle,
    crossSession: vi.fn(),
    rejected: vi.fn(),
  });
  onTestFinished(listener.close);
  const parent = join(dir.path, 'run');
  mkdirSync(parent, { mode: 0o700 });
  const file = join(parent, 'private');
  writeFileSync(file, listener.token, { mode: 0o600 });
  const start = (stdin: Readable, stdout: Writable, args: string[], tokenFile = file) =>
    runRuntimeHelper(
      [...args, '--port', String(listener.port), '--token-file', tokenFile],
      { stdin, stdout },
      { KODA_BRIDGE_TOKEN: listener.token },
      random,
      clock,
    );
  const serve = (stdin: Readable, stdout: Writable) => start(stdin, stdout, ['mcp']);
  const invoke = (
    stdout: Writable,
    args: string[] = [],
    body: string | Buffer = input,
    tokenFile = file,
  ) => start(Readable.from([body]), stdout, args, tokenFile);
  async function run(args: string[] = [], body: string | Buffer = input, tokenFile = file) {
    let out = '';
    const stream = new Writable({
      write(data, _encoding, done) {
        out += String(data);
        done();
      },
    });
    return { code: await invoke(stream, args, body, tokenFile), out };
  }
  return { invoke, serve, handle, file, run, dir: dir.path, clock };
}

it.each(HELPER_CASES)('R4563 $name', async ({ args, input: body, reply, out, code }) => {
  const f = await peer();
  f.handle.mockImplementation(async () => reply ?? '');
  expect(await f.run([...args], body)).toEqual({ code, out });
  if (reply === undefined) expect(f.handle).not.toHaveBeenCalled();
  else expect(f.handle).toHaveBeenCalled();
});

it.each([
  { args: ['pre-tool-use'], code: 2 },
  { args: ['mcp'], code: 1 },
])('L05 §5.6 fails delivery once when $args loses stdout', async ({ args, code }) => {
  const f = await peer();
  let writes = 0;
  const sink = new Writable({
    write(_chunk, _encoding, done) {
      writes++;
      done(new Error('closed consumer'));
    },
  });
  sink.on('error', vi.fn());
  expect(await f.invoke(sink, args)).toBe(code);
  expect(f.handle).toHaveBeenCalledOnce();
  expect(writes).toBe(1);
});

const rpcCall = (id: number, method = 'tools/call') =>
  JSON.stringify({ jsonrpc: '2.0', id, method }) + '\n';

it('R5851 a call that waits for a person holds no other call back, and lines stay whole', async () => {
  const f = await peer();
  const release = new Map<number, () => void>();
  f.handle.mockImplementation(async (_path, value) => {
    const { id } = value as { id: number };
    await new Promise<void>((resolve) => release.set(id, resolve));
    return JSON.stringify({ jsonrpc: '2.0', id, result: {} });
  });
  const lines: string[] = [];
  const held: (() => void)[] = [];
  const stream = new Writable({
    highWaterMark: 1,
    write(chunk, _encoding, done) {
      lines.push(String(chunk));
      held.push(done);
    },
  });
  const pending = f.invoke(stream, ['mcp'], rpcCall(1) + rpcCall(2) + rpcCall(3));
  await vi.waitFor(() => expect([...release.keys()].sort()).toEqual([1, 2, 3]));
  release.get(2)?.();
  await vi.waitFor(() => expect(lines).toHaveLength(1));
  release.get(1)?.();
  release.get(3)?.();
  expect(lines.map((l) => JSON.parse(l) as unknown)).toMatchObject([{ id: 2 }]);
  for (const count of [2, 3]) {
    held.shift()?.();
    await vi.waitFor(() => expect(lines).toHaveLength(count));
  }
  held.shift()?.();
  expect(await pending).toBe(0);
});

it('R5851 a CLI that gives a call up ends only that call, and its later calls still work', async () => {
  const f = await peer();
  const gone = vi.fn();
  f.handle.mockImplementation(async (_path, value, signal) => {
    const { id } = value as { id: number };
    if (id === 1)
      await new Promise<void>((resolve) => {
        signal?.addEventListener('abort', () => {
          gone();
          resolve();
        });
      });
    return JSON.stringify({ jsonrpc: '2.0', id, result: {} });
  });
  const stdin = new PassThrough();
  let out = '';
  const stdout = new PassThrough();
  stdout.on('data', (data) => {
    out += String(data);
  });
  const pending = f.serve(stdin, stdout);
  stdin.write(rpcCall(1));
  await vi.waitFor(() => expect(f.handle).toHaveBeenCalledOnce());
  stdin.write(
    '{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":1,"reason":"timed out"}}\n',
  );
  await vi.waitFor(() => expect(gone).toHaveBeenCalledOnce());
  stdin.end(rpcCall(2));
  expect(await pending).toBe(0);
  expect(out).toBe('{"jsonrpc":"2.0","id":2,"result":{}}\n');
});

it('L05 AC 20 denies a relocated token and never falls back to the environment', async () => {
  const f = await peer();
  expect((await f.run()).out).toBe(hook('allow') + '\n');
  const alias = join(f.dir, 'alias');
  symlinkSync(join(f.dir, 'run'), alias, process.platform === 'win32' ? 'junction' : 'dir');
  const other = join(f.dir, 'another');
  mkdirSync(other);
  const tokens = [join(alias, 'private'), join(other, 'missing'), other];
  for (const token of tokens)
    expect(await f.run([], input, token)).toEqual({ code: 0, out: hook('deny') + '\n' });
  if (process.platform !== 'win32') {
    chmodSync(f.file, 0o644);
    expect((await f.run()).out).toBe(hook('deny') + '\n');
    chmodSync(f.file, 0o600);
  }
  linkSync(f.file, join(other, 'linked'));
  expect(await f.run(['mcp'])).toEqual({ code: 1, out: '' });
  expect(f.handle).toHaveBeenCalledOnce();
});

it('L05 AC 8 rejects invalid arguments, oversize input and malformed signed replies', async () => {
  const f = await peer();
  const deny = { code: 0, out: hook('deny') + '\n' };
  expect(await f.run(['--unknown'])).toEqual(deny);
  expect(await f.run([], ' '.repeat(1_048_577))).toEqual(deny);
  expect(await f.run(['mcp'], ' '.repeat(1_048_577) + '\n')).toEqual({ code: 1, out: '' });
  expect(f.handle).not.toHaveBeenCalled();
  f.handle.mockResolvedValueOnce(hook('unknown'));
  expect(await f.run()).toEqual(deny);
  f.handle.mockResolvedValueOnce('{"jsonrpc":"2.0","id":1}');
  expect(await f.run(['mcp'])).toEqual({ code: 0, out: UNANSWERED });
});

it('L05 §5.6 blocks a hook whose decision cannot be delivered', async () => {
  const f = await peer();
  const writing = vi.fn();
  const pending = f.invoke(new Writable({ write: writing }));
  const settled = vi.fn();
  void pending.then(settled);
  await vi.waitFor(() => expect(writing).toHaveBeenCalledOnce());
  f.clock.advance(9999);
  expect(settled).not.toHaveBeenCalled();
  f.clock.advance(1);
  expect(await pending).toBe(2);
  expect(f.clock.pendingTimers()).toBe(0);
});

it('L05 §5.7 preserves an authenticated ask for the permission prompt', async () => {
  const f = await peer();
  f.handle.mockResolvedValueOnce(hook('ask'));
  expect((await f.run()).out).toBe(hook('ask') + '\n');
});

it('L05 §5.6 binds MCP replies to requests and preserves valid errors and notifications', async () => {
  const f = await peer();
  const notification = '{"jsonrpc":"2.0","method":"notifications/initialized"}\n';
  const error = { jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'missing' } };
  f.handle.mockResolvedValueOnce(JSON.stringify(error));
  expect(await f.run(['mcp'])).toEqual({ code: 0, out: JSON.stringify(error) + '\n' });
  f.handle.mockResolvedValueOnce('');
  expect(await f.run(['mcp'], notification)).toEqual({ code: 0, out: '' });
  for (const response of [
    '',
    JSON.stringify({ ...error, id: 2 }),
    JSON.stringify({ ...error, result: {} }),
  ]) {
    f.handle.mockResolvedValueOnce(response);
    expect(await f.run(['mcp'])).toEqual({ code: 0, out: UNANSWERED });
  }
  expect(await f.run(['mcp'], notification)).toEqual({ code: 0, out: '' });
});
