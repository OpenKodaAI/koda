import { existsSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, it, onTestFinished } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { shortFolder } from '../../../../test/fixtures/short-folder';
import { fire, give, indexOf, optIn, runsHere, vaultOf, type Pair } from './m10-autonomy-fixture';
import { mirrorPair, said } from './m10-mirror-fixture';

const TIME = { timeout: 90_000 };
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));

/** Both clocks go on until the work is done. */
async function during<T>(h: Pair, work: Promise<T>): Promise<T> {
  let over = false;
  const done = work.finally(() => (over = true));
  while (!over) {
    h.t.clock.advance(20);
    await sleep(10);
  }
  return done;
}
/** The address of the host leads to another machine now. */
async function moved(h: Pair) {
  const home = shortFolder('koda-moved-');
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const other = await h.p.hosts.server({ home });
  const { hosts } = h.t.client;
  const { port } = await hosts.get({ id: h.p.id });
  await hosts.update({ id: h.p.id, patch: { port: other.port } });
  await hosts.connect({ id: h.p.id }).catch(() => undefined);
  await h.p.hosts.reaches(h.p.id, 'blocked');
  await hosts.trustKey({ id: h.p.id, sha256: other.hostKey.fingerprint });
  return { home, port };
}
const working = async (h: Pair) => {
  await optIn(h);
  const { id } = await give(h);
  await h.until(() => indexOf(h)[0]?.state).toBe('present');
  await h.load(Array.from({ length: 6 }, () => said('Quiet')));
  return id;
};
const linkOf = async (h: Pair) => {
  const { linkState, error, coreState } = await h.t.client.hosts.get({ id: h.p.id });
  return { linkState, error: error?.key, coreState };
};
const code = (work: Promise<unknown>) =>
  work.then(
    () => 'done',
    (error: { code: string }) => error.code,
  );
const CHANGED = { linkState: 'needs_user', error: 'host.place_changed' };

describe.skipIf(process.platform === 'win32')(
  'L24b §5.23.1: another machine at the address of a host',
  TIME,
  () => {
    it('R5432: nothing goes there, forget does not say removed, and the way back works', async () => {
      const h = await pair();
      const id = await working(h);
      const { home, port } = await moved(h);
      await h.p.hosts.reaches(h.p.id, 'needs_user');
      expect(await linkOf(h)).toMatchObject(CHANGED);
      // Not even the folder of Koda is made there.
      expect(readdirSync(home)).toEqual([]);

      // The machine before goes on, and nobody here says that it is over.
      await fire(h, id, 1);
      const { hosts } = h.t.client;
      // A new name would forget it as well.
      expect(await code(hosts.update({ id: h.p.id, patch: {}, resetNamespace: true }))).toBe(
        'host.place_changed',
      );
      const { value } = await during(h, hosts.forget({ id: h.p.id }));
      expect(value).toMatchObject({
        ...{ removed: false, unreachable: false },
        owed: { cleanupPending: true, cleanupError: { code: 'host.place_changed' } },
      });
      expect(value.owed.uninstalls.map(({ automationId }) => automationId)).toEqual([id]);
      expect(existsSync(join(h.p.space, 'vault.key'))).toBe(true);
      expect(vaultOf(h)).toHaveLength(1);
      expect(runsHere(h, id)).toEqual([]);
      expect(readdirSync(home)).toEqual([]);

      // Back at the old address, what is owed is done there.
      await hosts.update({ id: h.p.id, patch: { port } });
      await hosts.connect({ id: h.p.id }).catch(() => undefined);
      await h.p.hosts.reaches(h.p.id, 'blocked');
      await hosts.trustKey({ id: h.p.id, sha256: h.p.server.hostKey.fingerprint });
      await h.until(() => existsSync(join(h.p.space, 'vault.key'))).toBe(false);
      await expect
        .poll(async () => (await hosts.get({ id: h.p.id })).cleanupPending ?? false)
        .toBe(false);
      // What it did alone came home first.
      expect(runsHere(h, id)).toHaveLength(1);
    });

    it('R5432: a person gives the machine before up, and hears what it still has', async () => {
      const h = await pair();
      const id = await working(h);
      await moved(h);
      await h.p.hosts.reaches(h.p.id, 'needs_user');
      const { hosts } = h.t.client;
      // The person can also leave it alone for now. The next connection asks again.
      await hosts.disconnect({ id: h.p.id });
      expect((await linkOf(h)).linkState).toBe('idle');
      expect(await code(hosts.connect({ id: h.p.id }))).toBe('host.place_changed');
      const [owed] = await hosts.owed({ id: h.p.id });
      expect(owed).toMatchObject({ reachable: false, uninstalls: [{ automationId: id }] });
      expect(await code(hosts.abandon({ id: h.p.id, confirm: true }))).toBe('done');
      expect(await hosts.owed({})).toEqual([]);
    });

    it('R5432: a machine that lost its Koda is asked about like another one', async () => {
      const h = await pair();
      await working(h);
      await h.away();
      renameSync(h.p.space, `${h.p.home}/elsewhere`);
      h.p.server.link.restore();
      expect(await code(h.t.client.hosts.connect({ id: h.p.id }))).toBe('host.place_changed');
      expect(await linkOf(h)).toMatchObject(CHANGED);
      expect(existsSync(h.p.space)).toBe(false);
      // It is there again: a disk that was not mounted, or a copy that was put back.
      renameSync(`${h.p.home}/elsewhere`, h.p.space);
      await h.t.client.hosts.connect({ id: h.p.id });
      expect((await linkOf(h)).linkState).toBe('online');
    });

    it('R5432: the same machine at another address goes on as before', async () => {
      const h = await pair();
      await working(h);
      const same = await h.p.hosts.server({ home: h.p.home });
      const { hosts } = h.t.client;
      await hosts.update({ id: h.p.id, patch: { port: same.port } });
      await hosts.connect({ id: h.p.id }).catch(() => undefined);
      await h.p.hosts.reaches(h.p.id, 'blocked');
      await hosts.trustKey({ id: h.p.id, sha256: same.hostKey.fingerprint });
      await h.p.hosts.reaches(h.p.id, 'online');
      expect((await linkOf(h)).error).toBeUndefined();
    });

    it('R5432: without automations another machine is no question, but nothing is removed', async () => {
      const h = await pair();
      await moved(h);
      await h.p.hosts.reaches(h.p.id, 'online');
      const { value } = await during(h, h.t.client.hosts.forget({ id: h.p.id }));
      expect(value).toMatchObject({
        ...{ removed: false, unreachable: false },
        owed: { cleanupPending: true, cleanupError: { code: 'host.place_changed' } },
      });
      expect(existsSync(h.p.space)).toBe(true);
    });
  },
);
