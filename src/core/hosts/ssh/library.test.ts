import { createServer, type AddressInfo } from 'node:net';
import ssh2 from 'ssh2';
import type { ConnectConfig } from 'ssh2';
import { afterEach, describe, expect, it } from 'vitest';
import { makeSshKey, startFakeAgent, startFakeSsh, type FakeSsh } from '../../../../test/fake-ssh';

/** What the connection takes for granted in `ssh2`. An update of the library is checked here. */

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});
const me = makeSshKey();
async function serve(): Promise<FakeSsh> {
  const server = await startFakeSsh({ users: { me: { keys: [me.publicKey], password: 'pw' } } });
  closers.push(() => server.close());
  return server;
}

type Failure = Error & { level?: string };
/** The first end of an attempt, and every error on the way. */
async function open(to: { host: string; port: number }, config: ConnectConfig) {
  const client = new ssh2.Client();
  closers.push(() => void client.destroy());
  const errors: Failure[] = [];
  const ready = await new Promise<boolean>((resolve) => {
    client.once('ready', () => resolve(true));
    client.once('close', () => resolve(false));
    client.on('error', (error: Failure) => errors.push(error));
    client.connect({ username: 'me', readyTimeout: 0, ...to, ...config });
  });
  return { client, ready, errors };
}
const say = (client: ssh2.Client) =>
  new Promise<string>((resolve, reject) =>
    client.exec('echo hi', (error, channel) => {
      if (error) return reject(error);
      let text = '';
      channel.on('data', (chunk: Buffer) => (text += chunk.toString()));
      channel.on('close', () => resolve(text));
    }),
  );

describe('ssh2', () => {
  it('shows the host key before any login, and again at each key exchange', async () => {
    const server = await serve();
    const seen: string[] = [];
    let logins = -1;
    const { client, ready } = await open(server, {
      privateKey: me.privateKey,
      hostVerifier: (blob: Buffer) => {
        if (logins < 0) logins = server.log.auth.length;
        seen.push(blob.toString('base64'));
        return true;
      },
    });
    expect([ready, logins]).toEqual([true, 0]);
    // Only the server begins one by itself (`RekeyLimit`). The method for it is not public.
    (client as unknown as { _protocol: { rekey(): void } })._protocol.rekey();
    expect(await say(client)).toBe('hi\n');
    expect(seen).toHaveLength(2);
    expect(seen[1]).toBe(seen[0]);
    expect((client as unknown as { _remoteVer: string })._remoteVer).toBe('OpenSSH_9.6');
  });

  it('sends nothing of the login to a server whose key was refused', async () => {
    const server = await serve();
    const refused = await open(server, { password: 'pw', hostVerifier: () => false });
    expect(refused.ready).toBe(false);
    expect(refused.errors.map(({ level }) => level)).toEqual(['handshake']);
    expect(server.log.auth).toEqual([]);
  });

  it('asks for the methods, then whether a key would do, then for the signature', async () => {
    const server = await serve();
    await open(server, { privateKey: me.privateKey });
    const steps = server.log.auth.map(({ method, signed, accepted }) => [method, signed, accepted]);
    expect(steps).toEqual([
      ['none', undefined, false],
      ['publickey', false, true],
      ['publickey', true, true],
    ]);
  });

  it('goes on to the next method when the agent is gone, and says so', async () => {
    const server = await serve();
    const agent = await startFakeAgent([me]);
    await agent.close();
    const { ready, errors } = await open(server, {
      agent: agent.path,
      password: 'pw',
      authHandler: ['agent', 'password'],
    });
    expect(ready).toBe(true);
    expect(errors.map(({ level }) => level)).toEqual(['agent']);
  });

  it('waits for a silent server as long as it is told', async () => {
    const silent = createServer(() => undefined);
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    closers.push(() => void silent.close());
    const { port } = silent.address() as AddressInfo;
    const { errors } = await open({ host: '127.0.0.1', port }, { readyTimeout: 100 });
    expect(errors[0]?.level).toBe('client-timeout');
  });
});
