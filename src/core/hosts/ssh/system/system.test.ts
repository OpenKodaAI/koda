import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import ssh2 from 'ssh2';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  makeSshKey,
  startFakeAgent,
  startFakeSsh,
  type FakeSshOptions,
} from '../../../../../test/fake-ssh';
import { hasOpenSsh } from '../../../../../test/fixtures/openssh-config';
import { KodaError } from '../../../kernel';
import { tempDir } from '../../../kernel/testing';
import type { HostChannel } from '../../ports';
import { systemRig } from './testing';

/** The user's own `ssh` against a server of this file (L24b §5.2). The container has OpenSSH. */

async function text(stream: AsyncIterable<Buffer>) {
  const parts: Buffer[] = [];
  for await (const part of stream) parts.push(part);
  return Buffer.concat(parts).toString();
}
async function said(channel: HostChannel) {
  const [out, err, exit] = await Promise.all([
    text(channel.stdout as AsyncIterable<Buffer>),
    text(channel.stderr as AsyncIterable<Buffer>),
    channel.exited,
  ]);
  return { out, err, ...exit };
}

async function setup(options: Partial<FakeSshOptions> = {}, env: Record<string, string> = {}) {
  const dir = tempDir('koda-system-ssh-');
  onTestFinished(dir.cleanup);
  const rig = systemRig(dir.path, env);
  const fake = await startFakeSsh({
    users: { ada: { keys: [rig.pair.publicKey] } },
    ...options,
  });
  onTestFinished(() => fake.close());
  const at = { address: fake.host, port: fake.port };
  const good = { ...at, hostKey: rig.trusted(fake.hostKey.fingerprint) };
  async function open(...[values = {}, request]: Partial<Parameters<typeof rig.open>>) {
    const opened = await rig.open({ ...good, ...values }, request);
    onTestFinished(async () => {
      opened.end();
      await opened.first.closed;
    });
    return opened;
  }
  return { ...rig, fake, at, good, open };
}

describe.skipIf(!hasOpenSsh || process.platform === 'win32')("the user's own ssh", () => {
  it('runs commands over one connection, with their input, both outputs and their end', async () => {
    const { open, fake, local } = await setup();
    const { link } = await open();
    expect(link.server).toBe('OpenSSH_9.6');
    const channel = await link.exec('/bin/sh -s', { class: 'short' });
    channel.stdin.end('echo out; echo err >&2; exit 7\n');
    expect(await said(channel)).toEqual({ out: 'out\n', err: 'err\n', code: 7, signal: null });
    const many = await Promise.all(
      Array.from({ length: 5 }, (_, at) => link.exec(`echo ${at}`, { class: 'short' }).then(said)),
    );
    expect(many.map(({ out }) => out)).toEqual(['0\n', '1\n', '2\n', '3\n', '4\n']);
    expect(fake.log.commands.map(({ command }) => command)[0]).toBe('/bin/sh -s');
    expect(fake.log.auth.filter(({ accepted, signed }) => accepted && signed)).toHaveLength(1);
    // What `ssh` is started with names the host once, and no command joins by the user's file.
    expect(local.started.filter(({ args }) => args.includes('-M'))).toHaveLength(1);
  });

  it('gives a command a terminal of the host with its size, and tells it of a new one', async () => {
    const { open } = await setup();
    const { link } = await open();
    const channel = await link.exec('/bin/sh -s', {
      class: 'long',
      pty: { cols: 91, rows: 33, term: 'xterm-256color' },
    });
    channel.stdin.write('stty size; echo $TERM; while :; do sleep 0.1; stty size; done\n');
    let seen = '';
    channel.stdout.on('data', (chunk: Buffer) => (seen += chunk.toString()));
    await expect.poll(() => seen).toContain('33 91\r\nxterm-256color');
    channel.resize(120, 40);
    await expect.poll(() => seen).toContain('40 120');
    channel.close();
    await channel.exited.catch(() => undefined);
  });

  it('L24b §5.2: opens the file transfer also when the library makes a key that it cannot read (R5358)', async () => {
    const { open } = await setup();
    const { link } = await open();
    // The public half of this one began with a zero, which the library dropped.
    const broken = { public: 'ssh-ed25519 AAAA', private: 'none' };
    const made = vi
      .spyOn(ssh2.utils, 'generateKeyPairSync')
      .mockImplementationOnce((() => broken) as unknown as typeof ssh2.utils.generateKeyPairSync);
    onTestFinished(() => made.mockRestore());
    const sftp = await link.sftp();
    expect(made).toHaveBeenCalledTimes(2);
    sftp.end();
  });

  it('moves files, and reaches an address and a socket of the host', async () => {
    const { open, fake } = await setup();
    const { link } = await open();
    const sftp = await link.sftp();
    const big = Buffer.alloc(3_000_000, 'koda');
    await new Promise<void>((resolve, reject) =>
      sftp.writeFile(join(fake.home, 'big'), big, (error) => (error ? reject(error) : resolve())),
    );
    expect(readFileSync(join(fake.home, 'big')).equals(big)).toBe(true);
    sftp.end();

    const server = createServer((socket) => socket.end('hello'));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    onTestFinished(() => void server.close());
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    expect(await text(await link.dial({ host: '127.0.0.1', port }))).toBe('hello');
    server.close();
    await expect(link.dial({ host: '127.0.0.1', port })).rejects.toMatchObject({
      code: 'host.unreachable',
    });
  });

  it('takes connections of the host', async () => {
    const { open } = await setup();
    const { link } = await open();
    const got: string[] = [];
    const { port, close } = await link.listen({ port: 0 }, (stream) => {
      stream.on('data', (part: Buffer) => got.push(part.toString()));
      // Not in the same turn: an answer takes a while.
      stream.on('end', () => void wait(20).then(() => stream.end('heard')));
    });
    expect(port).toBeGreaterThan(0);
    const { connect } = await import('node:net');
    // It stops sending and still receives, as with `nc -N`.
    const program = connect(port ?? 0, '127.0.0.1');
    program.end('from the host');
    expect(await text(program)).toBe('heard');
    expect(got).toEqual(['from the host']);
    await close();
  });

  it('L24b §5.3: shows an unknown key, refuses a changed one, and never writes the file', async () => {
    const { at, open, file, home, fake, shown, onKey, trusted, record, attempts } = await setup();
    const known = file('known_hosts', '# mine\n');
    await expect(open({ ...at, hostKey: null }, { onKey })).rejects.toMatchObject({
      code: 'host.untrusted_key',
    });
    expect(shown[0]).toMatchObject({
      verdict: 'unknown',
      key: { alg: 'ssh-ed25519', sha256: fake.hostKey.fingerprint },
    });
    const other = trusted(makeSshKey().fingerprint);
    await expect(open({ hostKey: other }, { onKey })).rejects.toMatchObject({
      code: 'host.key_mismatch',
      event: 'key-mismatch',
    });
    // The server heard nothing of a login, not even a name.
    expect(fake.log.auth).toEqual([]);
    expect(readFileSync(known, 'utf8')).toBe('# mine\n');

    // A key that the user's own file has is known here too.
    const line = `[${fake.host}]:${fake.port} ${fake.hostKey.publicKey}\n`;
    file('known_hosts', line);
    await open({ hostKey: null }, { onKey });
    expect(shown.at(-1)?.key.check).toMatchObject({ verdict: 'match', record: true });
    expect(readFileSync(join(home, '.ssh', 'known_hosts'), 'utf8')).toBe(line);
    expect((await attempts.plan(record(at))).system?.args.join(' ')).not.toContain('koda-key');
  });

  it('L24b AC 61: a stored passphrase opens the key, and is in no argument and no variable', async () => {
    const locked = makeSshKey('ed25519', 'open sesame');
    const { open, file, secrets, local } = await setup({
      users: { ada: { keys: [locked.publicKey] } },
    });
    const keyPath = file('locked', locked.privateKey);
    await expect(open({ keyPath })).rejects.toMatchObject({ code: 'host.secret_missing' });
    secrets.set('ref', 'open sesame');
    const { link } = await open({ keyPath, passphraseSecret: 'ref' });
    expect((await link.exec('echo in', { class: 'short' }).then(said)).out).toBe('in\n');
    expect(JSON.stringify(local.started)).not.toContain('sesame');
    secrets.set('ref', 'wrong');
    await expect(open({ keyPath, passphraseSecret: 'ref' })).rejects.toMatchObject({
      event: 'auth-rejected',
    });
  });

  it('R5248: a stored passphrase opens a key whose path is longer than `ssh` says', async () => {
    const locked = makeSshKey('ed25519', 'open sesame');
    const { open, file, secrets } = await setup({
      users: { ada: { keys: [locked.publicKey] } },
    });
    const keyPath = file(`${'a-long-name-'.repeat(9)}key`, locked.privateKey);
    secrets.set('ref', 'open sesame');
    const { link } = await open({ keyPath, passphraseSecret: 'ref' });
    expect((await link.exec('echo in', { class: 'short' }).then(said)).out).toBe('in\n');
  });

  it("never passes the user's own program for questions on to ssh", async () => {
    const own = { SSH_ASKPASS: '/bin/echo', SSH_ASKPASS_REQUIRE: 'never', MINE: 'kept' };
    const { open, secrets, local } = await setup({ users: { ada: { password: 'hunter2' } } }, own);
    secrets.set('ref', 'hunter2');
    const { link } = await open({ auth: 'password', keyPath: null, passwordSecret: 'ref' });
    await link.exec('true', { class: 'short' }).then(said);
    const started = local.started.filter(({ command }) => command === 'ssh');
    expect(started.length).toBeGreaterThan(2);
    for (const { args, env } of started) {
      expect(env['MINE']).toBe('kept');
      const asked = args.includes('-M');
      expect(env['SSH_ASKPASS_REQUIRE']).toBe(asked ? 'force' : undefined);
      if (asked) expect(env['SSH_ASKPASS']).toMatch(/koda-ssh-[^/]+\/ask$/);
      else expect(env).not.toHaveProperty('SSH_ASKPASS');
    }
  });

  it('gives a password once, asks the person who waits, and asks nobody in the background', async () => {
    const { open, secrets, fake } = await setup({
      users: { ada: { password: 'hunter2' } },
    });
    const how = { auth: 'password' as const, keyPath: null, passwordSecret: 'ref' };
    secrets.set('ref', 'hunter2');
    await open(how);
    secrets.set('ref', 'other');
    fake.log.auth.length = 0;
    await expect(open(how)).rejects.toMatchObject({ event: 'auth-rejected' });
    expect(fake.log.auth.filter(({ method }) => method === 'password')).toHaveLength(1);
    await expect(open({ ...how, passwordSecret: null })).rejects.toMatchObject({
      code: 'host.auth_interactive_required',
    });
    const asked: string[] = [];
    await open(
      { ...how, passwordSecret: null },
      {
        ask({ prompts }) {
          asked.push(...prompts.map(({ text: words }) => words));
          return Promise.resolve(['hunter2']);
        },
      },
    );
    expect(asked).toEqual([`ada@${fake.host}'s password: `]);
  });

  it.each(['vault.locked', 'vault.unreadable'] as const)(
    'L24b §6: %s ends the attempt at once as one that needs a person (R5765)',
    async (code) => {
      const { open, secrets, fake } = await setup({ users: { ada: { password: 'hunter2' } } });
      secrets.get = () => {
        throw new KodaError(code);
      };
      // Nobody listens to it in the Core, so one of these would end the process.
      const unhandled = vi.fn();
      process.on('unhandledRejection', unhandled);
      onTestFinished(() => void process.off('unhandledRejection', unhandled));
      await expect(
        open({ auth: 'password', keyPath: null, passwordSecret: 'ref' }),
      ).rejects.toMatchObject({
        ...{ code: 'host.secret_missing', event: 'needs-user', reason: 'secret' },
      });
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).not.toHaveBeenCalled();
      expect(fake.log.auth.filter(({ method }) => method === 'password')).toEqual([]);
    },
    60_000,
  );

  it('L24b AC 61: refuses a file that sends variables or starts a command, by its name', async () => {
    const { open, file, at } = await setup();
    const alias = { alias: 'box', address: null, port: 22, username: null };
    const where = `Host box\n  HostName ${at.address}\n  Port ${at.port}\n  User ada\n`;
    for (const [line, directive] of [
      ['SendEnv MINE', 'SendEnv'],
      ['SetEnv A=b', 'SetEnv'],
    ] as const) {
      file('config', `${where}  ${line}\n`);
      await expect(open(alias)).rejects.toMatchObject({
        code: 'host.ssh_config_unsupported',
        messageRef: { params: { directive } },
      });
    }
    file(
      'config',
      `${where}\nHost *\n  ForwardAgent yes\n  RemoteCommand false\n  RequestTTY yes\n`,
    );
    const { link } = await open(alias);
    const { out } = await link.exec('echo "ran <$SSH_AUTH_SOCK>"', { class: 'short' }).then(said);
    expect(out).toBe('ran <>\n');
  });

  it("L24b AC 61: a login that only the user's ssh knows is named when Koda's own client fails", async () => {
    const { open, file, at, fake } = await setup({ users: { ada: { keys: [] } } });
    const key = file('company', makeSshKey().privateKey);
    file(
      'config',
      `Host box\n  HostName ${at.address}\n  Port ${at.port}\n  User ada\n  IdentityFile ${key}\n  CertificateFile ${key}-cert.pub\n`,
    );
    const alias = { alias: 'box', address: null, port: 22, username: null } as const;
    const values = { ...alias, auth: 'agent', keyPath: null, transport: 'ssh2' } as const;
    await expect(open(values)).rejects.toMatchObject({
      code: 'host.ssh_config_unsupported',
      event: 'needs-user',
      messageRef: { params: { directive: 'CertificateFile' } },
    });
    // Koda tried what it has: the file may name a key that opens the host without the certificate.
    expect(fake.log.auth.some(({ method }) => method === 'publickey')).toBe(true);
  });

  it('gives the agent only to the command that may have it', async () => {
    const agent = await startFakeAgent([makeSshKey()]);
    onTestFinished(() => agent.close());
    const { open, local, fake } = await setup({}, { SSH_AUTH_SOCK: agent.path });
    const { link } = await open();
    await link.exec('true', { class: 'short' }).then(said);
    expect(fake.log.requests).not.toContain('auth-agent-req@openssh.com');
    const forwarded = await link.exec('echo with', { class: 'short', forwardAgent: true });
    expect((await said(forwarded)).out).toBe('with\n');
    expect(fake.log.requests).toContain('auth-agent-req@openssh.com');
    // Its connection ends with it.
    const masters = local.started.filter(({ args }) => args.includes('-M'));
    expect(masters).toHaveLength(2);
    await expect.poll(local.running).toBe(1);
  });

  it('names what an older ssh does not know', async () => {
    const bin = tempDir('koda-old-ssh-');
    onTestFinished(bin.cleanup);
    const old = `#!/bin/sh\necho 'command-line: line 0: Bad configuration option: knownhostscommand' >&2\nexit 255\n`;
    writeFileSync(join(bin.path, 'ssh'), old, { mode: 0o755 });
    const { open } = await setup({}, { PATH: `${bin.path}:${process.env['PATH'] ?? ''}` });
    await expect(open()).rejects.toMatchObject({
      code: 'host.ssh_config_unsupported',
      messageRef: { params: { directive: 'knownhostscommand' } },
    });
  });

  it('spreads work over connections where the server allows one session', async () => {
    const { open, local } = await setup({ maxSessions: 1 });
    const { link } = await open();
    const channels = await Promise.all(
      Array.from({ length: 3 }, () => link.exec('cat', { class: 'long' })),
    );
    channels.forEach((channel, at) => channel.stdin.end(String(at)));
    const words = await Promise.all(channels.map(said));
    expect(words.map(({ out }) => out)).toEqual(['0', '1', '2']);
    expect(local.started.filter(({ args }) => args.includes('-M')).length).toBeGreaterThan(1);
  });

  it('says that the host is offline when the connection ends, and leaves nothing behind', async () => {
    const { open, fake, local } = await setup();
    const { link, first } = await open();
    const channel = await link.exec('sleep 60', { class: 'long' });
    channel.stdout.resume();
    channel.stderr.resume();
    fake.link.cut();
    await link.lost;
    await expect(channel.exited).rejects.toMatchObject({ code: 'host.offline' });
    await expect(link.exec('echo', { class: 'short' })).rejects.toMatchObject({
      code: 'host.offline',
    });
    expect(first.isOpen()).toBe(false);
    await expect.poll(local.running).toBe(0);
    const control = local.started.find(({ args }) => args.includes('-M'))?.args ?? [];
    const socket = /ControlPath="(.+)"/.exec(control.join('\n'))?.[1] ?? '';
    expect(socket).toContain('koda-ssh-');
    await expect.poll(() => existsSync(join(socket, '..'))).toBe(false);
  });
});
