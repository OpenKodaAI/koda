import ssh2 from 'ssh2';
import type { ConnectConfig } from 'ssh2';
import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest';
import { fingerprintOf } from '../fake-ssh';
import {
  buildImage,
  describeSsh,
  isMusl,
  privileged,
  startSshContainer,
  type SshContainer,
} from '.';

function connect(host: SshContainer, config: ConnectConfig = {}): Promise<ssh2.Client> {
  const client = new ssh2.Client();
  return new Promise((resolve, reject) => {
    client.on('ready', () => resolve(client)).on('error', reject);
    client.connect({
      host: host.link.host,
      port: host.link.port,
      username: 'dev',
      privateKey: host.key.privateKey,
      ...config,
    });
  });
}
function run(client: ssh2.Client, command: string): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve, reject) =>
    client.exec(command, (error, channel) => {
      if (error) return reject(error);
      let out = '';
      let code: number | null = null;
      channel.on('data', (chunk: Buffer) => (out += chunk.toString()));
      channel.stderr.on('data', (chunk: Buffer) => (out += chunk.toString()));
      channel.on('exit', (value: number | null) => (code = value));
      channel.on('close', () => resolve({ code, out }));
    }),
  );
}

describeSsh('L28 §5.3: the container with OpenSSH', () => {
  let host: SshContainer;
  beforeAll(async () => {
    const image = await buildImage('host');
    host = await startSshContainer({ image, sshd: ['MaxSessions 2'], sandbox: true });
  }, 600_000);
  afterAll(() => host?.close());

  it('answers with its own key and the shell of each user', async () => {
    let seen = '';
    for (const [user, shell] of Object.entries({
      dev: '/bin/sh',
      bash: '/bin/bash',
      fish: '/usr/bin/fish',
      csh: '/bin/csh',
    })) {
      const client = await connect(host, {
        username: user,
        hostVerifier: (key: Buffer) => {
          seen = fingerprintOf(key);
          return true;
        },
      });
      expect(await run(client, 'echo $SHELL $HOME')).toEqual({
        code: 0,
        out: `${shell} /home/${user}\n`,
      });
      client.end();
    }
    expect(seen).toBe(host.hostFingerprint);
  });

  it('has no network, the oldest supported C library and a working sandbox', async () => {
    const client = await connect(host);
    onTestFinished(() => void client.end());
    expect((await run(client, 'ip -br link | grep -v "^lo "; true')).out).toBe('');
    // musl says it on the other stream and has another number for each release of Alpine.
    const libc = (await run(client, 'ldd --version 2>&1 | head -1')).out;
    expect(libc).toContain(isMusl ? 'musl libc' : '2.31');
    expect(
      await run(client, 'bwrap --unshare-all --ro-bind / / --proc /proc --dev /dev echo inside'),
    ).toEqual({ code: 0, out: 'inside\n' });
  });

  it('keeps to the limits it was started with', async () => {
    const client = await connect(host);
    onTestFinished(() => void client.end());
    const open = () =>
      new Promise<string>((resolve) =>
        client.exec('sleep 5', (error) => resolve(error ? error.message : 'open')),
      );
    expect(await Promise.all([open(), open(), open()])).toEqual([
      'open',
      'open',
      expect.stringContaining('open failed'),
    ]);
  });

  it('keeps its files over a restart and ends its processes', async () => {
    await host.put('dev', '/home/dev/a/b.txt', 'kept');
    const client = await connect(host);
    client.on('error', () => undefined);
    await run(client, 'setsid sleep 1000 >/dev/null 2>&1 & echo started');
    expect(await host.run(['pgrep', '-c', 'sleep'])).toMatch(/^[1-9]/);
    await host.restart();
    const again = await connect(host);
    onTestFinished(() => void again.end());
    expect((await run(again, 'cat a/b.txt; stat -c %a a/b.txt')).out).toBe('kept600\n');
    expect((await run(again, 'pgrep -f "[s]leep 1000"')).out).toBe('');
  });
});

describeSsh('L28 §5.3: the container with an init', () => {
  it.runIf(privileged)(
    'starts systemd, which starts a service of a user at boot',
    async () => {
      const host = await startSshContainer({ image: await buildImage('systemd'), init: true });
      onTestFinished(() => host.close());
      const booted = async () => {
        for (;;) {
          const { out } = await host.exec(['systemctl', 'is-system-running']);
          if (/running|degraded/.test(out)) return;
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
      };
      await booted();
      await host.put(
        'dev',
        '/home/dev/.config/systemd/user/probe.service',
        '[Service]\nExecStart=/bin/sleep 1000\n[Install]\nWantedBy=default.target\n',
      );
      await host.run(['loginctl', 'enable-linger', 'dev']);
      const client = await connect(host);
      client.on('error', () => undefined);
      const user = 'XDG_RUNTIME_DIR=/run/user/$(id -u) systemctl --user';
      expect(await run(client, `${user} enable --now probe`)).toMatchObject({ code: 0 });
      await host.restart();
      await booted();
      const again = await connect(host);
      onTestFinished(() => void again.end());
      await expect
        .poll(async () => (await run(again, `${user} is-active probe`)).out, { timeout: 20_000 })
        .toBe('active\n');
      // A computer that starts again can write, and so can its programs.
      expect(await run(again, 'touch after && echo written')).toMatchObject({ out: 'written\n' });
    },
    600_000,
  );
});
