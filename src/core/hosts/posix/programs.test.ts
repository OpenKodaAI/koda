import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { text } from 'node:stream/consumers';
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
import { realClock } from '../../kernel';
import { tempDir } from '../../kernel/testing';
import { POSIX_STREAM_SUPERVISOR, superviseRuntime } from '../../workspace';
import type { HostCommand, HostDriver } from '../ports';
import { fakeDriver } from './testing';

/** The private folder of an agent CLI and its forward (L24b §5.31 items 2 to 4). */

const never = new AbortController().signal;
let t: Awaited<ReturnType<typeof fakeDriver>>;
let driver: HostDriver;
async function host(options: Parameters<typeof fakeDriver>[0] = {}) {
  t = await fakeDriver({ streamSupervisor: POSIX_STREAM_SUPERVISOR, ...options });
  driver = t.driver;
}
afterEach(() => t.close());

async function runs(id: string, command: Omit<HostCommand, 'cwd' | 'env'>) {
  const channel = await driver.pipes(id, { cwd: t.host.home, env: {}, ...command });
  const proc = await superviseRuntime(
    { ...channel, exited: channel.exited.then(({ code }) => ({ exitCode: code, signal: null })) },
    realClock,
    never,
  );
  const out: Buffer[] = [];
  const read = (async () => {
    for await (const chunk of proc.output) out.push(Buffer.from(chunk));
    return Buffer.concat(out).toString();
  })();
  return { proc, seen: () => Buffer.concat(out).toString(), read };
}

describe.skipIf(process.platform === 'win32')('the folder of a program with pipes', () => {
  it('L24b AC 22: has the files before the program starts, private, and in no list of processes', async () => {
    await host();
    const id = t.ids.next('prc');
    const { folder } = await driver.programs.open(id);
    expect(folder).toBe(`${driver.scratch}/rts/${id}`);
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    const body = 'key-\'; rm -rf "$HOME"\n%s\\n é';
    const script = `cat "${folder}/mcp.json"; echo; echo there; read x`;
    const { proc, seen, read } = await runs(id, {
      argv: ['/bin/sh', '-c', script],
      files: [
        { name: 'mcp.json', body },
        { name: 'bridge.token', body: 'canary-9271' },
      ],
    });
    await expect.poll(seen).toBe(`${body}\nthere\n`);
    for (const name of ['mcp.json', 'bridge.token'])
      expect(statSync(join(folder, name)).mode & 0o777).toBe(0o600);
    expect(execFileSync('ps', ['-eo', 'args']).toString()).not.toContain('canary-9271');
    expect(JSON.stringify(t.host.log)).not.toContain('canary-9271');
    proc.endInput();
    await read;
    await proc.exited;
    await expect.poll(() => readdirSync(join(driver.scratch, 'rts'))).toEqual([]);
  });

  it('takes the place of nothing that is there already, and writes no other name', async () => {
    await host();
    const id = t.ids.next('prc');
    const { folder } = await driver.programs.open(id);
    writeFileSync(join(folder, 'mcp.json'), 'somebody');
    const command = { argv: ['/bin/true'], cwd: t.host.home, env: {} };
    const start = (name: string) => driver.pipes(id, { ...command, files: [{ name, body: 'x' }] });
    await expect(start('mcp.json')).rejects.toMatchObject({ code: 'tool.unavailable' });
    await expect(start('../mcp.json')).rejects.toThrow();
    await driver.programs.close(id);
    expect(existsSync(folder)).toBe(false);
  });

  it('leads its socket and a port of the host to this computer', async () => {
    await host();
    const id = t.ids.next('prc');
    const { socketPath } = await driver.programs.open(id);
    if (!socketPath) throw new Error('The home folder of this test is too long');
    expect(Buffer.byteLength(socketPath)).toBeLessThan(104);
    const heard: string[] = [];
    // The answer comes after the end of the question: a side that stopped sending still receives.
    const accept = (stream: Duplex) => {
      let said = '';
      stream.on('data', (part: Buffer) => (said += part.toString()));
      stream.on('end', () => {
        heard.push(said);
        stream.end('hi');
      });
    };
    const socket = await driver.programs.listen(id, 'socket', accept);
    const port = await driver.programs.listen(id, 'port', accept);
    expect(socket.port).toBeNull();
    for (const at of [{ path: socketPath }, { port: port.port ?? 0, host: '127.0.0.1' }]) {
      const client = connect(at);
      client.end('hello');
      expect(await text(client)).toBe('hi');
    }
    await expect.poll(() => heard).toEqual(['hello', 'hello']);
    await socket.close();
    await port.close();
  });

  it('says where a server forbids it, and where a name is too long', async () => {
    await host({ forwarding: false });
    const id = t.ids.next('prc');
    await driver.programs.open(id);
    for (const at of ['socket', 'port'] as const)
      await expect(driver.programs.listen(id, at, () => undefined)).rejects.toMatchObject({
        code: 'host.forwarding_denied',
      });
    t.close();
    const { path, cleanup } = tempDir();
    onTestFinished(cleanup);
    const long = join(path, 'h'.repeat(60));
    mkdirSync(long);
    await host({ home: long });
    expect((await driver.programs.open(id)).socketPath).toBeNull();
  });

  it('is gone with the next connection when nobody removed it', async () => {
    await host();
    const id = t.ids.next('prc');
    const { folder, socketPath } = await driver.programs.open(id);
    writeFileSync(join(folder, 'bridge.token'), 'x');
    await t.open();
    expect(existsSync(folder)).toBe(false);
    expect(existsSync(join(String(socketPath), '..'))).toBe(false);
  });
});
