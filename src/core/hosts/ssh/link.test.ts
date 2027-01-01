import { connect, createServer, type AddressInfo } from 'node:net';
import { once } from 'node:events';
import type { Duplex } from 'node:stream';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { realClock } from '../../kernel';
import { POSIX_COMMAND, runScript } from '../script';
import { fakeLink } from './testing';

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});
async function open(options: Parameters<typeof fakeLink>[0] = {}) {
  const fake = await fakeLink(options);
  closers.push(fake.close);
  return fake;
}
/** Everything that a stream says until it has said `text`. */
async function heard(stream: Duplex, text: string): Promise<string> {
  let all = '';
  while (!all.includes(text)) {
    const [chunk] = (await once(stream, 'data')) as [Buffer];
    all += chunk.toString();
  }
  return all;
}

describe('the link to a host', () => {
  it.skipIf(process.platform === 'win32')(
    'L24b §5.5: a script gets its exit code and both outputs, also when it ends at once',
    async () => {
      const { link } = await open();
      const run = (script: string) =>
        runScript(link.exec, POSIX_COMMAND, script, { timeoutMs: 5_000 }, realClock);
      expect(await run('echo out; echo err >&2; exit 7')).toEqual({
        code: 7,
        stdout: 'out\n',
        stderr: 'err\n',
      });
      // Together: the places on the connection are given back each time.
      const all = await Promise.all(Array.from({ length: 24 }, (_, at) => run(`echo ${at}`)));
      expect(all.map(({ stdout }) => Number(stdout))).toEqual([...all.keys()]);
      // More than is kept still lets the command end.
      const long = await run('head -c 300000 /dev/zero | tr "\\0" x');
      expect([long.code, long.stdout.length]).toEqual([0, 64 * 1024]);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'L24b §5.5: a script that takes too long, is given up or loses its link says which',
    async () => {
      const { link, host } = await open();
      const run = (timeoutMs: number, signal?: AbortSignal) =>
        runScript(link.exec, POSIX_COMMAND, 'sleep 20', { timeoutMs, signal }, realClock);
      await expect(run(100)).rejects.toMatchObject({ code: 'host.unreachable' });
      await expect(run(5_000, AbortSignal.timeout(100))).rejects.toMatchObject({
        code: 'rpc.cancelled',
      });
      const lost = run(20_000);
      await expect.poll(() => host.log.commands.length).toBe(3);
      host.link.cut();
      await expect(lost).rejects.toMatchObject({ code: 'host.offline' });
      await link.lost;
      await expect(run(100)).rejects.toMatchObject({ code: 'host.offline' });
    },
  );

  it('L24b §5.9: reaches a port of the host, and the host reaches this computer', async () => {
    const { link } = await open();
    const echo = createServer((socket) => socket.pipe(socket));
    echo.listen(0, '127.0.0.1');
    await once(echo, 'listening');
    closers.push(() => void echo.close());
    const out = await link.dial({ host: '127.0.0.1', port: (echo.address() as AddressInfo).port });
    out.write('ahoy');
    expect(await heard(out, 'ahoy')).toBe('ahoy');
    out.destroy();

    const at = await link.listen({ port: 0 }, (stream) => void stream.end('from here'));
    const back = connect(at.port ?? 0, '127.0.0.1');
    expect(await heard(back, 'here')).toBe('from here');
    await at.close();
    const [error] = (await once(connect(at.port ?? 0, '127.0.0.1'), 'error')) as [Error];
    expect(error).toMatchObject({ code: 'ECONNREFUSED' });

    const folder = await mkdtemp(join(tmpdir(), 'koda-link-'));
    // Windows has no socket in a folder. What listens under a name there is a named pipe.
    const path =
      process.platform === 'win32' ? `\\\\.\\pipe\\${basename(folder)}` : join(folder, 's');
    const socket = await link.listen({ socketPath: path }, (stream) => void stream.pipe(stream));
    const near = await link.dial({ socketPath: path });
    near.write('round');
    expect(await heard(near, 'round')).toBe('round');
    near.destroy();
    await socket.close();
    await expect(link.dial({ socketPath: path })).rejects.toMatchObject({
      code: 'host.unreachable',
    });
  });

  it('L24b §6: a server that forwards nothing is not taken for a lost link', async () => {
    const { link } = await open({ forwarding: false });
    const denied = { code: 'host.forwarding_denied' };
    await expect(link.dial({ host: '127.0.0.1', port: 9 })).rejects.toMatchObject(denied);
    await expect(link.listen({ port: 0 }, () => undefined)).rejects.toMatchObject(denied);
  });
});
