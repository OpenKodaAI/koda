import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import ssh2 from 'ssh2';
import type { ConnectConfig, SFTPWrapper } from 'ssh2';
import { expect, it, onTestFinished } from 'vitest';
import {
  fingerprintOf,
  makeSshKey,
  startFakeAgent,
  startFakeSsh,
  type FakeSsh,
  type FakeSshOptions,
} from '.';

const posixOnly = it.skipIf(process.platform === 'win32');

async function start(options: Partial<FakeSshOptions> = {}): Promise<FakeSsh> {
  const server = await startFakeSsh({ users: { dev: { password: 'pw' } }, ...options });
  onTestFinished(() => server.close());
  return server;
}
/** Signs in, or rejects with the error of the client. */
async function client(
  server: FakeSsh,
  config: ConnectConfig = { password: 'pw' },
): Promise<ssh2.Client> {
  const one = new ssh2.Client();
  onTestFinished(() => void one.destroy());
  await new Promise<void>((resolve, reject) => {
    one.on('ready', resolve).on('error', reject);
    one.connect({
      host: server.host,
      port: server.port,
      username: 'dev',
      ...config,
    });
  });
  return one;
}
/** The end of a short command arrives with its start, so the listeners are there at once. */
function run(one: ssh2.Client, command: string, input = '', options = {}) {
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  let end: { code: number | null; signal: string | undefined } | undefined;
  return new Promise<{ code: number | null; signal: string | undefined; out: string; err: string }>(
    (resolve, reject) =>
      one.exec(command, options, (error, channel) => {
        if (error) return reject(error);
        channel.on('data', (chunk: Buffer) => out.push(chunk));
        channel.stderr.on('data', (chunk: Buffer) => err.push(chunk));
        channel.on('exit', (code: number | null, signal?: string) => {
          end = { code, signal };
        });
        channel.on('close', () => {
          if (!end) return reject(new Error('The command has no end'));
          const [text, errors] = [out, err].map((parts) => Buffer.concat(parts).toString());
          resolve({ ...end, out: text ?? '', err: errors ?? '' });
        });
        channel.end(input);
      }),
  );
}

posixOnly(
  'L28 §5.3: runs a command in a home of its own, with its input and both outputs',
  async () => {
    const server = await start({ env: { EXTRA: 'yes' }, acceptEnv: ['LC_KODA'] });
    const one = await client(server);
    const all = await run(one, 'cat; pwd; echo "$EXTRA $LC_KODA $OTHER" >&2; exit 3', 'in\n', {
      env: { LC_KODA: 'sent', OTHER: 'no' },
    });
    expect(all).toMatchObject({ code: 3, out: `in\n${server.home}\n`, err: 'yes sent \n' });
    expect((await run(one, 'kill -TERM $$')).signal).toBe('SIGTERM');
    expect(server.log.commands).toHaveLength(2);
    expect(server.log.commands[0]).toMatchObject({
      user: 'dev',
      pty: false,
      env: { LC_KODA: 'sent' },
    });
  },
);

posixOnly('L28 §5.3: gives a terminal of the size that was asked', async () => {
  const one = await client(await start());
  // node-pty gives up on what was not read 200 ms after the end, and a busy computer takes longer.
  const { out } = await run(one, 'stty size; test -t 0 && echo tty; sleep 1', '', {
    pty: { cols: 101, rows: 33 },
  });
  expect(out.replaceAll('\r', '')).toBe('33 101\ntty\n');
});

it('L28 §5.3: signs in with a key, an encrypted key and answers, and records each attempt', async () => {
  const [good, other] = [makeSshKey(), makeSshKey('ecdsa')];
  const locked = makeSshKey('ed25519', 'secret words');
  const server = await start({
    users: {
      dev: { keys: [good.publicKey, locked.publicKey] },
      otp: { interactive: { prompts: ['Code: '], answers: ['123456'] } },
    },
  });
  await client(server, { privateKey: good.privateKey });
  expect(server.log.auth.at(-1)).toEqual({
    user: 'dev',
    method: 'publickey',
    key: good.fingerprint,
    signed: true,
    accepted: true,
  });
  await client(server, {
    privateKey: locked.privateKey,
    passphrase: 'secret words',
  });
  await expect(client(server, { privateKey: other.privateKey })).rejects.toThrow(/authentication/i);
  const otp = new ssh2.Client();
  onTestFinished(() => void otp.destroy());
  await new Promise<void>((resolve, reject) => {
    otp.on('ready', resolve).on('error', reject);
    otp.on('keyboard-interactive', (_name, _text, _lang, prompts, finish) =>
      finish(prompts.map(() => '123456')),
    );
    otp.connect({ host: server.host, port: server.port, username: 'otp', tryKeyboard: true });
  });
  expect(server.log.auth.at(-1)).toMatchObject({ method: 'keyboard-interactive', accepted: true });
});

it('L28 §5.3: signs in through an agent that counts its requests', async () => {
  const [held, rsa] = [makeSshKey(), makeSshKey('rsa')];
  const agent = await startFakeAgent([rsa, held]);
  onTestFinished(() => agent.close());
  for (const key of [held, rsa]) {
    const server = await start({ users: { dev: { keys: [key.publicKey] } } });
    await client(server, { agent: agent.path });
    expect(server.log.auth.at(-1)).toMatchObject({ key: key.fingerprint, accepted: true });
    expect(agent.requests.at(-1)).toEqual({ kind: 'sign', key: key.fingerprint });
  }
});

it('L28 §5.3: shows its host key before any sign-in', async () => {
  const server = await start();
  let seen = '';
  await expect(
    client(server, {
      password: 'pw',
      hostVerifier: (key: Buffer) => {
        seen = fingerprintOf(key);
        return false;
      },
    }),
  ).rejects.toThrow();
  expect(seen).toBe(server.hostKey.fingerprint);
  expect(server.log.auth).toEqual([]);
});

posixOnly('L28 §5.3: serves files, folders and links of the home', async () => {
  const server = await start();
  mkdirSync(join(server.home, 'd'));
  writeFileSync(join(server.home, 'd', 'a.txt'), 'hello');
  symlinkSync('a.txt', join(server.home, 'd', 'l'));
  const one = await client(server);
  const sftp = await new Promise<SFTPWrapper>((resolve, reject) =>
    one.sftp((error, made) => (error ? reject(error) : resolve(made))),
  );
  const call = <T>(work: (done: (error: unknown, value?: T) => void) => void) =>
    new Promise<T>((resolve, reject) =>
      work((error, value) => (error ? reject(error as Error) : resolve(value as T))),
    );
  expect(await call<Buffer>((done) => sftp.readFile('d/a.txt', done))).toEqual(
    Buffer.from('hello'),
  );
  await call((done) => sftp.writeFile('d/b.bin', Buffer.alloc(300_000, 7), { mode: 0o600 }, done));
  expect(readFileSync(join(server.home, 'd', 'b.bin'))).toEqual(Buffer.alloc(300_000, 7));
  const list = await call<{ filename: string }[]>((done) => sftp.readdir('d', done));
  expect(list.map(({ filename }) => filename).sort()).toEqual(['a.txt', 'b.bin', 'l']);
  expect(await call<string>((done) => sftp.readlink('d/l', done))).toBe('a.txt');
  await expect(call((done) => sftp.rename('d/a.txt', 'd/b.bin', done))).rejects.toThrow();
  await expect(call((done) => sftp.stat('missing', done))).rejects.toMatchObject({ code: 2 });
  expect(await call<string>((done) => sftp.realpath('d/../d', done))).toBe(join(server.home, 'd'));
});

it('L28 §5.3: forwards to this computer only, by the name of a second host too', async () => {
  const echo = createServer((socket) => socket.end('far'));
  await new Promise<void>((resolve) => echo.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => void echo.close());
  const { port } = echo.address() as AddressInfo;
  const server = await start({
    route: (host) => (host === 'inner.test' ? { host: '127.0.0.1', port } : undefined),
  });
  const one = await client(server);
  const open = (host: string) =>
    new Promise<string>((resolve, reject) =>
      one.forwardOut('127.0.0.1', 0, host, 22, (error, channel) => {
        if (error) return reject(error);
        channel.on('data', (chunk: Buffer) => resolve(chunk.toString()));
      }),
    );
  expect(await open('inner.test')).toBe('far');
  await expect(open('example.com')).rejects.toThrow();
  expect(server.log.forwards).toEqual([
    { host: 'inner.test', port: 22 },
    { host: 'example.com', port: 22 },
  ]);
  // The other way: a port of the host that leads here.
  const bound = await new Promise<number>((resolve, reject) =>
    one.forwardIn('127.0.0.1', 0, (error, made) => (error ? reject(error) : resolve(made))),
  );
  expect(bound).toBeGreaterThan(0);
});

posixOnly(
  'L28 §5.3: ends a channel whose other side broke off and not only one that ended',
  async () => {
    // It closes with bytes that nobody read, so the system sends a reset and no end of the stream.
    const peers = createServer({ pauseOnConnect: true }, (socket) => {
      socket.on('error', () => undefined);
      setTimeout(() => socket.destroy(), 100);
    });
    const server = await start();
    const path = join(server.home, 'peer.sock');
    await new Promise<void>((resolve) => peers.listen(path, resolve));
    onTestFinished(() => void peers.close());
    const one = await client(server);
    const over = await new Promise<string>((resolve, reject) =>
      one.openssh_forwardOutStreamLocal(path, (error, channel) => {
        if (error) return reject(error);
        channel.on('close', () => resolve('closed'));
        channel.on('error', () => undefined);
        channel.resume();
        channel.write('nobody reads this');
        setTimeout(() => resolve('still open'), 3_000);
      }),
    );
    expect(over).toBe('closed');
  },
);

it('L28 §5.3: answers a command from the test and a banner of Windows', async () => {
  const server = await start({
    ident: 'OpenSSH_for_Windows_9.5',
    handlers: [
      ({ command, stream, exit }) => {
        if (command !== 'ver') return false;
        stream.write('Microsoft Windows');
        exit(0);
        return true;
      },
    ],
  });
  const one = await client(server);
  expect(await run(one, 'ver')).toMatchObject({ code: 0, out: 'Microsoft Windows' });
});

posixOnly('L28 §5.3: cuts, freezes and slows the link', async () => {
  const server = await start();
  const one = await client(server);
  server.link.freeze();
  let done = false;
  const late = run(one, 'echo late').finally(() => {
    done = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(done).toBe(false);
  server.link.restore();
  expect((await late).out).toBe('late\n');
  const gone = new Promise<void>((resolve) => one.on('close', () => resolve()));
  one.on('error', () => undefined);
  server.link.cut();
  await gone;
  await expect(client(server)).rejects.toThrow();
  server.link.restore();
  await client(server);
  expect(server.link.open()).toBe(1);
});
