import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest';
import { createIdGenerator, FakeClock } from '../../kernel';
import { fakeBuilds, file, smallBundle } from '../../../../test/fixtures/folder-host';
import { sshHost } from '../../../../test/fixtures/ssh-host';
import {
  buildImage,
  describeSsh,
  startSshContainer,
  type ContainerUser,
  type SshContainer,
} from '../../../../test/ssh-container';
import { createHostInstaller } from './installer';
import type { HostBuilds } from './ports';

const NS = 'ABCDEFGHJKMNPQRSTVWXYZ2345';
const OTHER = 'ZZCDEFGHJKMNPQRSTVWXYZ2345';
const VERSION = '1.2.3';
const signal = new AbortController().signal;
const ids = createIdGenerator(new FakeClock());
const installer = (builds: HostBuilds) => createHostInstaller({ builds, ids });

/** Notes its process as the Core of a host does, and stays when the connection ends. */
const CORE = `#!/bin/sh
run=$(dirname "$5")
setsid sh -c '
  began=$(awk "{ sub(/^.*[)] /, \\"\\"); print \\$20 }" /proc/$$/stat)
  echo "$$ $began" > "$1/core.pid"
  exec sleep 1000
' sh "$run" < /dev/null > /dev/null 2>&1 &
while [ ! -s "$run/core.pid" ]; do sleep 0.1; done
`;
const HELPERS = join(import.meta.dirname, '../../../../out/helpers/linux-x64');
const built = existsSync(join(HELPERS, 'koda-hook'));

describeSsh('Koda on a host with OpenSSH (L24b §5.13)', () => {
  let container: SshContainer;
  beforeAll(async () => {
    container = await startSshContainer({
      image: await buildImage('host'),
      noexec: ['/noexec'],
      small: ['/small'],
    });
  }, 600_000);
  afterAll(() => container?.close());

  async function host(user: ContainerUser, namespace = NS) {
    const opened = await sshHost(container, user, namespace);
    onTestFinished(() => opened.end());
    return opened;
  }
  const as = (user: ContainerUser, script: string) =>
    container.run(['sh', '-c', `cd /home/${user} && { ${script}; }`], { user });
  /** Puts `~/.koda` of a user on another disk, as a person with a small home does. */
  const move = (user: ContainerUser, disk: string) =>
    as(user, `rm -rf .koda && mkdir -p ${disk}/${user} && ln -s ${disk}/${user} .koda`);

  it.each(['dev', 'bash', 'fish', 'csh'] as const)(
    'L24b §5.5: goes in through the login shell of the user %s',
    async (user) => {
      const builds = fakeBuilds(smallBundle());
      const on = await host(user);
      const install = () => installer(builds).ensureCore(on, VERSION, { signal });
      expect(await install()).toEqual({ reused: false });
      expect(await install()).toEqual({ reused: true });
      expect(await as(user, 'stat -c "%a %U" .koda .koda/core .koda/core/1.2.3')).toBe(
        `700 ${user}\n`.repeat(3),
      );
      expect(await as(user, 'ls .koda/core')).toBe('1.2.3\n');
      expect(builds.downloads).toHaveLength(1);
    },
  );

  it('two desktops that install at once share one complete version', async () => {
    await as('other', 'rm -rf .koda');
    const builds = fakeBuilds(
      smallBundle([file('app/big.bin', randomBytes(400_000).toString('hex'))]),
    );
    const both = [await host('other'), await host('other', OTHER)];
    await Promise.all(both.map((on) => installer(builds).ensureCore(on, VERSION, { signal })));
    expect(await as('other', 'ls -A .koda/core')).toBe('1.2.3\n');
    expect((await as('other', 'cat .koda/core/1.2.3/.complete')).trim()).toBe(
      builds.manifest.coreBundles['linux-x64']?.sha256,
    );
  });

  it('says that a disk is full and leaves nothing on it', async () => {
    await move('other', '/small');
    const on = await host('other');
    const big = fakeBuilds(
      smallBundle([file('app/big.bin', randomBytes(400_000).toString('hex'))]),
    );
    await expect(installer(big).ensureCore(on, VERSION, { signal })).rejects.toMatchObject({
      code: 'host.disk_full',
    });
    const small = fakeBuilds(smallBundle());
    expect(await installer(small).ensureCore(on, VERSION, { signal })).toEqual({ reused: false });
    expect(await as('other', 'ls -A .koda/core')).toBe('1.2.3\n');
  });

  it('refuses a home that runs no programs before it sends anything', async () => {
    await move('other', '/noexec');
    const on = await host('other');
    const builds = fakeBuilds(smallBundle());
    await expect(installer(builds).ensureCore(on, VERSION, { signal })).rejects.toMatchObject({
      code: 'host.install_failed',
      messageRef: { params: { step: 'inspect', reason: 'noexec' } },
    });
    expect(builds.downloads).toEqual([]);
    expect(await installer(builds).ensureHelper(on, 'kodaHook', signal)).toBeUndefined();
  });

  it('starts a Core that outlives the connection, and stops that one only', async () => {
    const work = installer(fakeBuilds(smallBundle([file('bin/koda-core', CORE, true)])));
    await as('bash', 'rm -rf .koda');
    const first = await host('bash');
    await work.ensureCore(first, VERSION, { signal });
    await work.startCore(first, VERSION, { signal, loopback: false });
    first.end();
    const running = async () =>
      (await container.exec(['pgrep', '-u', 'bash', '-x', 'sleep'])).out.trim() !== '';
    expect(await running()).toBe(true);

    expect(await work.stopCore(await host('bash', OTHER), signal)).toEqual({ running: false });
    expect(await running()).toBe(true);
    const again = await host('bash');
    expect(await work.stopCore(again, signal)).toEqual({ running: true });
    expect(await running()).toBe(false);
    expect(await work.stopCore(again, signal)).toEqual({ running: false });

    // Its number belongs to somebody else after a restart of the computer.
    await work.startCore(again, VERSION, { signal, loopback: false });
    await container.restart();
    await as('bash', `sleep 1000 > /dev/null 2>&1 & echo $! 1 > .koda/n/${NS}/run/core.pid`);
    expect(await work.stopCore(await host('bash'), signal)).toEqual({ running: false });
    expect(await running()).toBe(true);
  });

  it.skipIf(!built && !process.env['CI'])(
    'brings the helpers, which run on the oldest system',
    async () => {
      const read = (name: string) => readFileSync(join(HELPERS, name));
      const helpers = { kodaHook: read('koda-hook'), kodaNetbridge: read('koda-netbridge') };
      const work = installer(fakeBuilds(smallBundle(), { helpers }));
      const on = await host('dev');
      for (const [name, program] of [
        ['kodaHook', 'koda-hook'],
        ['kodaNetbridge', 'koda-netbridge'],
      ] as const) {
        const path = await work.ensureHelper(on, name, signal);
        const pin = createHash('sha256').update(helpers[name]).digest('hex');
        expect(path).toBe(`/home/dev/.koda/bin/${pin}/${program}`);
        const said = await container.run([path ?? '', 'selftest'], { user: 'dev' });
        expect(JSON.parse(said)).toMatchObject({ helper: program });
      }
    },
  );
});
