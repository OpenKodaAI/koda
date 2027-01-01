import { createServer, type Server, type Socket } from 'node:net';
import { randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { tempDir } from '../../src/core/kernel/testing';
import { ended, program, run, start, windows } from './program';

const NODE = process.execPath;
const running = (pid: number) =>
  existsSync(`/proc/${pid}/stat`) && !/\) [ZX] /.test(readFileSync(`/proc/${pid}/stat`, 'utf8'));

async function proxy(serve: (socket: Socket) => void) {
  const dir = tempDir('koda-bridge-');
  onTestFinished(dir.cleanup);
  const path = join(dir.path, 'egress.sock');
  const server: Server = createServer({ allowHalfOpen: true }, (socket) => {
    socket.on('error', () => undefined);
    serve(socket);
  });
  await new Promise<void>((done) => server.listen(path, done));
  onTestFinished(() => void server.close());
  return path;
}

async function freePort() {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  await new Promise((done) => server.close(done));
  return String(typeof address === 'object' && address ? address.port : 0);
}

const echo = (socket: Socket) => void socket.pipe(socket);
/** Sends `size` bytes on each of `links` connections, half-closes them and counts what comes back. */
const client = `
const [port, links, size] = process.argv.slice(1).map(Number);
const net = require('node:net');
let left = links, bytes = 0;
for (let i = 0; i < links; i++) {
  const s = net.connect({ port, host: '127.0.0.1', allowHalfOpen: true });
  s.on('data', (d) => (bytes += d.length));
  s.on('error', (e) => { process.stderr.write(e.code + '\\n'); });
  s.on('close', () => { if (--left === 0) console.log(bytes); });
  s.end(Buffer.alloc(size, i));
}`;

describe.skipIf(windows || process.platform !== 'linux')('koda-netbridge', () => {
  it('checks itself', async () => {
    const { code, out } = await run('koda-netbridge', ['selftest'], '');
    expect({ code, ...(JSON.parse(out) as object) }).toEqual({
      code: 0,
      helper: 'koda-netbridge',
      protocol: 1,
    });
  });

  it('L24b §5.7 carries many connections and each end of them', async () => {
    const path = await proxy(echo);
    const port = await freePort();
    const args = [port, path, '--', NODE, '-e', client, port, '64', '300000'];
    expect(await run('koda-netbridge', args, '')).toEqual({
      code: 0,
      out: String(64 * 300_000) + '\n',
      err: '',
    });
  });

  it('keeps more connections waiting than it holds', async () => {
    const path = await proxy(echo);
    const port = await freePort();
    const child = spawn(
      '/bin/sh',
      ['-c', 'ulimit -n 64; exec "$@"', 'sh', program('koda-netbridge'), port, path, '--'].concat([
        '/bin/sh',
        '-c',
        'ulimit -n 64; exec "$@"',
        'sh',
        NODE,
        '-e',
        client,
        port,
        '30',
        '9000',
      ]),
    );
    expect((await ended(child)).out).toBe(String(30 * 9000) + '\n');
  });

  it('answers with the code of the program, also when a signal ended it', async () => {
    const path = await proxy(echo);
    const port = await freePort();
    const code = async (script: string) =>
      (await run('koda-netbridge', [port, path, '--', '/bin/sh', '-c', script], '')).code;
    expect(await code('exit 7')).toBe(7);
    expect(await code('kill -KILL $$')).toBe(137);
    // A process that the program leaves behind does not hold the bridge.
    expect(await code('sleep 30 >/dev/null 2>&1 </dev/null & exit 3')).toBe(3);
  });

  it('gives the program its streams, its signals and none of its own descriptors', async () => {
    const path = await proxy(echo);
    const port = await freePort();
    // The shell reads its own signals: while it starts a program it blocks them all for a moment.
    const signals = 'while read -r a b; do [ "$a" = SigBlk: ] && echo "$a $b"; done';
    const script = `cat; ls /proc/self/fd | tr "\\n" " "; trap "" TERM; ${signals} < /proc/$$/status`;
    const { out } = await run('koda-netbridge', [port, path, '--', '/bin/sh', '-c', script], 'in ');
    // What a program gets here without the bridge: the runner of a CI job leaves descriptors open
    // for all of its programs, and a shell may block signals for them.
    const alone = spawnSync('/bin/sh', ['-c', script], { input: 'in ', encoding: 'utf8' }).stdout;
    expect(out).toBe(alone);
    expect(out).toMatch(/^in 0 1 .*SigBlk: [0-9a-f]{16}\n$/);
  });

  it('says before it starts anything that there is no way out', async () => {
    const path = await proxy(echo);
    const port = await freePort();
    const held = createServer();
    await new Promise<void>((done) => held.listen(Number(port), '127.0.0.1', done));
    const touch = ['--', '/bin/sh', '-c', 'echo started'];
    expect(await run('koda-netbridge', [port, path, ...touch], '')).toMatchObject({
      code: 125,
      out: '',
    });
    await new Promise((done) => held.close(done));
    for (const args of [
      ['0', path, ...touch],
      ['65536', path, ...touch],
      ['12x', path, ...touch],
      [port, 'egress.sock', ...touch],
      [port, '/' + 'x'.repeat(120), ...touch],
      [port, path, '/bin/sh', '-c', 'echo started'],
      [port, path, '--'],
      [],
    ])
      expect(await run('koda-netbridge', args, ''), args.join(' ')).toMatchObject({
        code: 125,
        out: '',
      });
    expect((await run('koda-netbridge', [port, path, '--', 'no-such-program'], '')).code).toBe(127);
    expect((await run('koda-netbridge', [port, path, '--', '/etc/hostname'], '')).code).toBe(126);
  });

  it('closes a connection when nobody answers behind the socket', async () => {
    const dir = tempDir('koda-bridge-none-');
    onTestFinished(dir.cleanup);
    const port = await freePort();
    const args = [port, join(dir.path, 'none.sock'), '--', NODE, '-e', client, port, '2', '10'];
    const { code, out } = await run('koda-netbridge', args, '');
    expect(code).toBe(0);
    expect(out).toBe('0\n');
  });

  it('takes the program with it when it is killed', async () => {
    const path = await proxy(echo);
    const port = await freePort();
    const child = start('koda-netbridge', [
      port,
      path,
      '--',
      '/bin/sh',
      '-c',
      'echo $$; exec sleep 30',
    ]);
    const pid = await new Promise<number>((done) =>
      child.stdout.once('data', (text: Buffer) => done(Number(text.toString()))),
    );
    child.kill('SIGKILL');
    await ended(child);
    // Nobody may have collected it yet, so a dead process can still have an entry.
    await vi.waitFor(() => expect(running(pid)).toBe(false));
  });

  const sandbox = spawnSync('bwrap', ['--unshare-all', '--ro-bind', '/', '/', 'true']).status === 0;
  it.skipIf(!sandbox)('L24b §5.7 is the only way out of a sandbox without a network', async () => {
    const secret = randomBytes(8).toString('hex');
    const path = await proxy((socket) => void socket.end(secret));
    const inside = [program('koda-netbridge'), '3128', path, '--', NODE, '-e'];
    const script = `
      const net = require('node:net');
      const s = net.connect(3128, '127.0.0.1');
      s.on('data', (d) => process.stdout.write(d));
      s.on('close', () => net.connect(80, '192.0.2.1').on('error', (e) => console.log(' ' + e.code)));`;
    const child = spawn('bwrap', [
      '--unshare-all',
      '--ro-bind',
      '/',
      '/',
      '--proc',
      '/proc',
      '--',
      ...inside,
      script,
    ]);
    child.stdin.end();
    expect((await ended(child)).out).toBe(secret + ' ENETUNREACH\n');
  });
});
