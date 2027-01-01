import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import WebSocket from 'ws';
import { version } from '../../../../package.json';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { fingerprintOf } from '../../../../test/fake-ssh';
import { runs } from '../../../../test/fake-windows/runner';
import { hasWindowsBundle, thisRelease, withWinsup } from '../../../../test/fixtures/host-bundle';
import { withWindowsRelease } from '../../../../test/fixtures/windows-release';
import { windowsHost } from '../../../../test/ssh-windows';
import { realWindows, type RealWindows } from '../../hosts/posix/testing';
import { coreLinksOf } from '../compose';
import { desktopFixture } from './m4-fixture';
import { hostsOf } from './m10-hosts-fixture';

/**
 * The Core that a release brings to a Windows host, behind the OpenSSH Server of the runner (CI job
 * `ssh-windows`, L24b §5.30). Once with the helper of Koda and once without a program of Koda.
 */

const MINUTES = 60_000;
const PATIENCE = { timeout: 3 * MINUTES, interval: 100 };

describe.runIf(hasWindowsBundle)('the Core of a release on a Windows host', () => {
  let there: RealWindows;
  let release: ReturnType<typeof thisRelease>;
  let fetched = 0;
  /** Another file of this job may have brought the release, which stays for every desktop. */
  let wasThere = false;
  beforeAll(async () => {
    there = await realWindows(false);
    wasThere = existsSync(`${there.driver.home}\\.koda\\core\\${version}`);
  }, MINUTES);
  afterAll(() => there?.close());

  it.each([{ tier: 'winsup' }, { tier: 'powershell' }] as const)(
    'L24b AC 52, S16: installs, outlives its connection and is reached through its port with $tier',
    { timeout: 15 * MINUTES },
    async ({ tier }) => {
      await withWindowsRelease(
        () => release.archive,
        async (url, asked) => {
          release = thisRelease('win32-x64', url);
          if (tier === 'winsup') withWinsup(release);
          await through(tier, asked);
        },
      );
    },
  );
  async function through(tier: string, asked: () => number) {
    const start = () => startFakeProviderServer([...defaultRoutes]);
    const t = await desktopFixture(start, undefined, undefined, undefined, () => ({
      config: () => ({ appVersion: release.version }),
      outside: () => ({ resourcesDir: release.resourcesDir }),
    }))(undefined, process.platform);
    const { host, port, user: username, key, hostKey } = windowsHost();
    const privateKey = readFileSync(key, 'utf8');
    const hosts = hostsOf(t, { privateKey, publicKey: '', fingerprint: '' });
    const id = await hosts.add('windows', { host, port, username });
    const { client } = t;
    const { namespace } = t.db.prepare('select namespace from hosts where id = ?').get(id) as {
      namespace: string;
    };
    const own = (name: string) => `${there.driver.home}\\.koda\\n\\${namespace}\\${name}`;
    const read = async (name: string) =>
      (await there.driver.files.read(own(name), { offset: 0, length: 20_000 })).toString().trim();
    const link = () => coreLinksOf(t.core).status(id);
    const until = <T>(ask: () => T) =>
      expect.poll(() => {
        t.clock.advance(100);
        return ask();
      }, PATIENCE);

    await client.hosts.update({ id, patch: { mode: 'remote-core' } });
    await hosts.trust(id, { hostKey: { fingerprint: fingerprintOf(hostKey) } });
    try {
      const { jobId } = (await client.hosts.installCore({ id })).value;
      const errors: unknown[] = [];
      for await (const frame of await client.hosts.job({ jobId })) {
        if (frame.type === 'items') errors.push(...frame.items.flatMap(({ error }) => error ?? []));
        if (frame.type === 'end') break;
      }
      expect(errors).toEqual([]);
      await until(() => link().state).toBe('linked');
      // The host fetched the release itself, and once for every desktop that uses it.
      fetched += asked();
      expect(fetched).toBe(wasThere ? 0 : 1);
      const about = () => client.hosts.get({ id });
      await until(async () => (await about()).capabilities?.windows?.driver).toBe(tier);
      const { coreVersion } = await about();
      expect(coreVersion).toBe(release.version);

      // The connection ends, and the Core is the same one afterwards.
      const serving = await read('run\\serve.pid');
      await client.hosts.disconnect({ id });
      await until(() => link().state).not.toBe('linked');
      expect(await read('run\\serve.pid')).toBe(serving);
      await client.hosts.connect({ id });
      await until(() => link().state).toBe('linked');
      expect(await read('run\\serve.pid')).toBe(serving);

      // A client that does not know the key is closed after the challenge.
      const [old = ''] = (await read('run\\core.port')).split(' ');
      const liar = new WebSocket(`ws://127.0.0.1:${old}/`);
      onTestFinished(() => liar.terminate());
      await new Promise((resolve, reject) => liar.once('open', resolve).once('error', reject));
      const said: string[] = [];
      const answered = new Promise<void>((resolve) =>
        liar.on('message', (data: Buffer) => {
          said.push(data.toString());
          resolve();
        }),
      );
      const closed = new Promise<number>((resolve) => liar.once('close', resolve));
      const meta = { contractMajor: 1, schemaVersion: '1' };
      liar.send(JSON.stringify({ v: 1, role: 'client', nonceC: 'A'.repeat(43), meta }));
      await answered;
      liar.send(JSON.stringify({ proofC: 'A'.repeat(43) }));
      expect(await closed).toBe(4401);
      expect(said).toHaveLength(1);

      // The Core dies, and another program has its number when the desktop looks for it.
      runs('taskkill.exe', '/T', '/F', '/PID', serving.split(' ')[0] ?? '');
      let visits = 0;
      const stranger = createServer((socket) => {
        visits += 1;
        socket.destroy();
      });
      onTestFinished(() => void stranger.close());
      await new Promise<void>((resolve, reject) =>
        stranger.once('error', reject).listen(Number(old), '127.0.0.1', resolve),
      );
      await until(() => link().state).not.toBe('linked');
      await until(() => link().state).toBe('linked');
      expect(visits).toBe(0);
      expect(await read('run\\serve.pid')).not.toBe(serving);

      expect((await client.hosts.forget({ id })).value).toMatchObject({ removed: true });
      expect(await there.driver.files.lstat(own('data'))).toBeNull();
    } catch (error) {
      // The log of the job is all that a reader has.
      const files = ['run\\serve.out', 'run\\serve.err', 'run\\serve.status', 'core-version'];
      const facts = files.map(async (name) => `${name}: ${await read(name).catch(() => '(none)')}`);
      const row = t.db.prepare('select core_state, core_version, last_error from hosts').all();
      const told = t.sink.records.filter(({ level }) => level !== 'debug').slice(-20);
      console.error(
        [...(await Promise.all(facts)), JSON.stringify([link(), row, told])].join('\n'),
      );
      throw error;
    }
  }
});
