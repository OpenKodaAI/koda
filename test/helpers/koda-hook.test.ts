import { randomBytes } from 'node:crypto';
import { chmodSync, linkSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { realClock } from '../../src/core/kernel';
import { tempDir } from '../../src/core/kernel/testing';
import { listenRuntimeBridge } from '../../src/core/provider-net';
import { HELPER_CASES, hookAnswer, UNANSWERED } from '../fixtures/runtime-helper';
import { ended, pathFor, run, start, windows } from './program';

const DENY = { code: 0, out: hookAnswer('deny') + '\n', err: '' };
const BLOCKED = { code: 1, out: '', err: '' };
const CALL = '{"jsonrpc":"2.0","id":1,"method":"ping"}\n';
const TOOL = '{"tool_name":"Bash"}';

type Handle = (path: string, value: unknown, signal: AbortSignal) => Promise<string>;

async function bridge(handle: Handle, socket?: string) {
  const dir = tempDir('koda-hook-');
  onTestFinished(dir.cleanup);
  const parent = join(dir.path, 'run');
  mkdirSync(parent, { mode: 0o700 });
  const listener = await listenRuntimeBridge({
    clock: realClock,
    random: randomBytes,
    processId: 'prc_TEST',
    helper: true,
    ...(socket ? { socket } : {}),
    handle,
    crossSession: vi.fn(),
    rejected: vi.fn(),
  });
  onTestFinished(listener.close);
  const file = join(parent, 'token');
  writeFileSync(file, listener.token, { mode: 0o600 });
  const port = ['--port', String(listener.port)];
  const withFile = (token = file) => [...port, '--token-file', pathFor(token)];
  return { dir: dir.path, parent, file, token: listener.token, port, withFile };
}

describe('koda-hook', () => {
  beforeAll(() => run('koda-hook', ['selftest'], ''));

  it('says its name and its protocol after it checked itself', async () => {
    const { code, out } = await run('koda-hook', ['selftest'], '');
    expect(code).toBe(0);
    expect(JSON.parse(out)).toEqual({ helper: 'koda-hook', protocol: 1 });
  });

  it.each(HELPER_CASES)('R4563 $name', async ({ args, input, reply, out, code }) => {
    const handle = vi.fn(async () => reply ?? '');
    const b = await bridge(handle);
    expect(await run('koda-hook', [...args, ...b.withFile()], input)).toEqual({
      code,
      out,
      err: '',
    });
    if (reply === undefined) expect(handle).not.toHaveBeenCalled();
    else expect(handle).toHaveBeenCalled();
  });

  it('L05 §5.14.2 waits for a person after the bridge took the call', async () => {
    const b = await bridge(async () => {
      await new Promise<void>((done) => void realClock.setTimer(11_000, done));
      return hookAnswer('allow');
    });
    const { out } = await run('koda-hook', b.withFile(), TOOL);
    expect(out).toBe(hookAnswer('allow') + '\n');
  }, 60_000);

  it.skipIf(windows)('L24b §5.31 reaches the bridge through a socket', async () => {
    const dir = tempDir('koda-hook-socket-');
    onTestFinished(dir.cleanup);
    const socket = join(dir.path, 'bridge.sock');
    const b = await bridge(async () => hookAnswer('allow'), socket);
    const args = ['--socket', socket, '--token-file', b.file];
    expect((await run('koda-hook', args, TOOL)).out).toBe(hookAnswer('allow') + '\n');
    expect(await run('koda-hook', ['--socket', b.file, ...args.slice(2)], TOOL)).toEqual(DENY);
  });

  it('reads the key from the environment only without a key file', async () => {
    const b = await bridge(async () => hookAnswer('allow'));
    const env = { KODA_BRIDGE_TOKEN: b.token };
    expect((await run('koda-hook', b.port, TOOL, env)).out).toBe(hookAnswer('allow') + '\n');
    expect(await run('koda-hook', b.port, TOOL)).toEqual(DENY);
    expect(await run('koda-hook', b.withFile(join(b.parent, 'none')), TOOL, env)).toEqual(DENY);
  });

  it('L05 AC 20 denies a key file that others can reach', async () => {
    const b = await bridge(async () => hookAnswer('allow'));
    const other = join(b.dir, 'other');
    mkdirSync(other, { mode: 0o700 });
    symlinkSync(b.parent, join(b.dir, 'alias'), windows ? 'junction' : 'dir');
    const at = (path: string) => run('koda-hook', b.withFile(path), TOOL);
    expect((await at(b.file)).out).toBe(hookAnswer('allow') + '\n');
    expect(await at(join(b.dir, 'alias', 'token'))).toEqual(DENY);
    expect(await at(b.parent)).toEqual(DENY);
    if (!windows) expect(await at(b.parent + '/../run/token')).toEqual(DENY);
    writeFileSync(join(other, 'long'), b.token + ' '.repeat(257), { mode: 0o600 });
    expect(await at(join(other, 'long'))).toEqual(DENY);
    if (!windows) {
      for (const [path, mode, back] of [
        [b.file, 0o640, 0o600],
        [b.parent, 0o750, 0o700],
      ] as const) {
        chmodSync(path, mode);
        expect(await at(b.file)).toEqual(DENY);
        chmodSync(path, back);
      }
    }
    linkSync(b.file, join(other, 'linked'));
    expect(await at(b.file)).toEqual(DENY);
  });

  it('L05 AC 8 refuses the key of another process', async () => {
    const handle = vi.fn(async () => hookAnswer('allow'));
    const b = await bridge(handle);
    for (const token of [
      b.token.replace('prc_TEST', 'prc_OTHER'),
      'prc_TEST.' + randomBytes(32).toString('base64url'),
      b.token.slice(0, -1),
      b.token + 'A',
      b.token + '\n',
      'x'.repeat(129) + b.token.slice('prc_TEST'.length),
      '.' + b.token,
      '',
    ])
      expect(await run('koda-hook', b.port, TOOL, { KODA_BRIDGE_TOKEN: token }), token).toEqual(
        DENY,
      );
    expect(handle).not.toHaveBeenCalled();
  });

  it('R5851 carries the next call while one waits for a person', async () => {
    let allow: (value: string) => void = () => undefined;
    const waiting = new Promise<string>((done) => (allow = done));
    const answer = (id: number) => JSON.stringify({ jsonrpc: '2.0', id, result: {} });
    const b = await bridge(async (_path, value) => {
      const { id } = value as { id: number };
      return id === 1 ? waiting : answer(id);
    });
    const child = start('koda-hook', ['mcp', ...b.withFile()]);
    const end = ended(child);
    const first = new Promise<string>((done) =>
      child.stdout.once('data', (part: Buffer) => done(part.toString())),
    );
    child.stdin.end(CALL + CALL.replace('1,', '2,'));
    expect(await first).toBe(answer(2) + '\n');
    allow(answer(1));
    expect(await end).toEqual({ code: 0, out: `${answer(2)}\n${answer(1)}\n`, err: '' });
  });

  it('R5851 ends only the call that the CLI gives up', async () => {
    const asked: unknown[] = [];
    let cut: () => void = () => undefined;
    const stopped = new Promise<void>((done) => (cut = done));
    const b = await bridge(async (_path, value, signal) => {
      asked.push(value);
      const { id } = value as { id: string };
      if (id !== 'slow') return JSON.stringify({ jsonrpc: '2.0', id, result: {} });
      child.stdin.write(
        '{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":"sl\\u006fw"}}\n',
      );
      await new Promise<void>((done) => signal.addEventListener('abort', () => done()));
      cut();
      return '';
    });
    const child = start('koda-hook', ['mcp', ...b.withFile()]);
    const end = ended(child);
    child.stdin.write('{"jsonrpc":"2.0","id":"slow","method":"ping"}\n');
    await stopped;
    child.stdin.end('{"jsonrpc":"2.0","id":"next","method":"ping"}\n');
    expect(await end).toEqual({
      code: 0,
      out: '{"jsonrpc":"2.0","id":"next","result":{}}\n',
      err: '',
    });
    expect(asked).toHaveLength(2);
  });

  it('R5851 stays for the next call when the bridge is gone', async () => {
    const b = await bridge(async () => '{"jsonrpc":"2.0","id":1,"result":{}}');
    const nobody = ['--port', '1', ...b.withFile().slice(2)];
    const { code, out } = await run('koda-hook', ['mcp', ...nobody], CALL.repeat(40));
    expect({ code, out }).toEqual({ code: 0, out: UNANSWERED.repeat(40) });
  });

  it('refuses arguments that it does not know', async () => {
    const b = await bridge(async () => hookAnswer('allow'));
    const env = { KODA_BRIDGE_TOKEN: b.token };
    const [, port = ''] = b.port;
    for (const args of [
      [],
      ['--port'],
      ['--port', '0'],
      ['--port', '65536'],
      ['--port', '+' + port],
      ['--port', port + ' '],
      ['--port', port, '--token-file'],
      ['--port', port, '--file', b.file],
      ['--socket', 'relative.sock'],
      ['--socket', '/' + 'x'.repeat(200)],
      ['pre-tool-use', 'pre-tool-use', '--port', port],
      ['--port', port, 'mcp'],
    ])
      expect(await run('koda-hook', args, TOOL, env), args.join(' ')).toEqual(DENY);
    expect(await run('koda-hook', ['mcp'], CALL, env)).toEqual(BLOCKED);
  });

  it('L05 §5.6 blocks a hook whose decision nobody takes', async () => {
    const b = await bridge(async () => hookAnswer('allow'));
    const child = start('koda-hook', b.withFile());
    child.stdout.destroy();
    child.stdin.end(TOOL);
    expect((await ended(child)).code).toBe(2);
  });
});
