import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, it, onTestFinished } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { shortFolder } from '../../../../test/fixtures/short-folder';
import { automation, install, indexOf, installRow, optIn, type Pair } from './m10-autonomy-fixture';
import { connectAccount, fakeIssuer, grantRows } from './m10-autonomy-grants-fixture';
import { mirrorPair, said } from './m10-mirror-fixture';

/** Koda leaves its hosts (L24b §5.23, L02 §5.11). What it deletes is named by the test. */

const TIME = { timeout: 60_000 };
const KEY_PAGE = 'https://platform.claude.com/settings/keys';
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));

/** A host with a permission of its own, a copied key and an automation. */
async function trusted() {
  const issuer = fakeIssuer({ revocation: 'endpoint' });
  const { connections } = issuer;
  const h = await pair({ desktop: { connections }, host: { overrides: { connections } } });
  await optIn(h);
  const accountId = await connectAccount(h);
  const { integrations } = h.t.client;
  const [id, agentId] = ['gitlab', h.agentId as `agt_${string}`];
  await integrations.setAgentAccess({ id, agentId, access: 'read', askFirst: false });
  await integrations.setAccountAgents({ id, accountId, agentIds: [agentId] } as never);
  await integrations.authorizeHost({ id, accountId, hostId: h.p.id } as never);
  const installed = await install(h, await automation(h, { cron: '0 0 1 1 *' }));
  await h.until(() => grantRows(h)[0]?.status).toBe('active');
  await h.until(() => indexOf(h).map(({ state }) => state)).toEqual(['present', 'present']);
  return { h, issuer, installed };
}
const row = (h: Pair) =>
  h.t.db.prepare('select * from hosts where id = ?').get(h.p.id) as Record<string, unknown>;
const secretsOf = (h: Pair) =>
  h.t.db
    .prepare("select count(*) from secrets where owner_kind = 'host' and owner_id = ?")
    .pluck()
    .get(h.p.id);
/** The row of this computer comes back with every database. */
const local = (h: Pair) =>
  h.t.db.prepare("select count(*) from hosts where kind = 'local'").pluck().get();
/** The clock of the desktop goes on while a command waits for it. */
async function during<T>(h: Pair, work: Promise<T>): Promise<T> {
  let over = false;
  const done = work.finally(() => (over = true));
  while (!over) {
    h.t.clock.advance(20);
    await sleep(10);
  }
  return done;
}

describe.skipIf(process.platform === 'win32')('Koda leaves its hosts', TIME, () => {
  it('L24b AC 77: an archived host that nobody reaches keeps its key until its cleanup is done', async () => {
    const { h } = await trusted();
    const { hosts } = h.t.client;
    await h.away();
    const { value } = await during(h, hosts.archive({ id: h.p.id }));
    expect(value).toMatchObject({ cleanup: 'pending', owed: { cleanupPending: true } });
    expect(row(h)).toMatchObject({ cleanup_pending: 1 });
    expect(row(h)['core_link_token_secret']).not.toBeNull();
    expect(secretsOf(h)).toBe(1);
    expect(existsSync(h.p.space)).toBe(true);
    h.p.server.link.restore();
    await h
      .until(() => {
        h.t.clock.advance(1_000);
        return row(h)['cleanup_pending'];
      })
      .toBe(0);
    expect(existsSync(h.p.space)).toBe(false);
    expect(secretsOf(h)).toBe(0);
  });

  it('L24b AC 77: giving a host up ends its permissions first, and lists the keys that it has', async () => {
    const { h, issuer, installed } = await trusted();
    const { hosts } = h.t.client;
    await expect(hosts.abandon({ id: h.p.id, confirm: true })).rejects.toMatchObject({
      code: 'host.abandon_unneeded',
    });
    await h.away();
    const [owed] = await hosts.owed({ id: h.p.id });
    expect(owed).toMatchObject({
      reachable: false,
      lastSyncAt: expect.any(String) as string,
      uninstalls: [{ automationId: installed.id }],
      oauthGrants: [{ vendor: 'gitlab', status: 'active', revocable: 'endpoint' }],
    });
    expect(owed?.vaultRefs).toContainEqual(
      expect.objectContaining({ kind: 'provider', vendor: 'anthropic', rotateUrl: KEY_PAGE }),
    );
    /** What was still here when the vendor heard of it. */
    const seen: unknown[] = [];
    const { db } = h.t.core;
    const write = db.write.bind(db);
    db.write = ((fn: never) => {
      const value: unknown = write(fn);
      seen.push([issuer.ended().length, secretsOf(h)]);
      return value;
    }) as typeof db.write;
    const { value } = await hosts.abandon({ id: h.p.id, confirm: true });
    db.write = write;
    expect(value.revoked).toMatchObject([{ ok: true }]);
    expect(value.manual).toMatchObject([{ kind: 'provider', rotateUrl: KEY_PAGE }]);
    expect(issuer.ended()).toEqual([`host:${h.p.id}`]);
    // Nobody ever saw the secrets gone while the vendor still took the permission.
    expect(seen).toContainEqual([1, 0]);
    expect(seen).not.toContainEqual([0, 0]);
    expect(installRow(h, installed.id)).toBeUndefined();
    expect(row(h)).toMatchObject({ core_state: 'none', autonomy: 'off', boot_service: 'none' });
  });

  it('L02 AC 35: "Delete everything" takes Koda off the host that answers and names the one that does not', async () => {
    const { h, issuer, installed } = await trusted();
    const { hosts, storage } = h.t.client;
    const home = shortFolder('koda-other-');
    onTestFinished(() => rmSync(home, { recursive: true, force: true }));
    const fake = await h.p.hosts.server({ home });
    const other = await h.p.hosts.add('laptop', fake);
    await h.p.hosts.trust(other, fake);
    const platform = h.t.db.prepare('select platform from hosts where id = ?').pluck();
    await h.until(() => platform.get(other)).not.toBeNull();
    const namespace = String(
      h.t.db.prepare('select namespace from hosts where id = ?').pluck().get(other),
    );
    const elsewhere = join(home, 'elsewhere');
    mkdirSync(join(home, '.koda/n', namespace, 'data'), { recursive: true });
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, 'mine'), 'mine');
    symlinkSync(elsewhere, join(home, '.koda/n', namespace, 'data/link'));

    await h.away();
    // What the person sees before, and can save.
    expect(await hosts.owed({ id: h.p.id })).toMatchObject([
      {
        ...{ name: 'studio', reachable: false, uninstalls: [{ automationId: installed.id }] },
        oauthGrants: [{ vendor: 'gitlab' }],
      },
    ]);
    expect(await hosts.owed({ id: other })).toMatchObject([{ reachable: true }]);

    h.t.dialogs.confirmed = true;
    const { value } = await during(h, storage.wipe({ confirm: 'delete-all' }));
    expect(value.results).toContainEqual({ step: 'hosts', target: 'laptop', ok: true });
    expect(value.results).toContainEqual({
      ...{ step: 'hosts', target: 'studio', ok: false },
      errorKey: expect.stringMatching(/^(host\.|rpc\.timeout)/) as string,
    });
    expect(issuer.ended()).toEqual([`host:${h.p.id}`]);
    expect(existsSync(join(home, '.koda'))).toBe(false);
    expect(existsSync(join(elsewhere, 'mine'))).toBe(true);
    expect(existsSync(h.p.space)).toBe(true);

    await h.t.restart(true, { locked: true });
    const count = (table: string) => h.t.db.prepare(`select count(*) from ${table}`).pluck().get();
    expect(count('hosts')).toBe(local(h));
    for (const table of ['secrets', 'host_installs', 'host_vault_index'])
      expect(count(table), table).toBe(0);
  });

  it('L02 AC 35: a host with a Core at work loses all of it, and another desktop keeps its own', async () => {
    const h = await pair();
    await h.load([said('Hello')]);
    await h.ask(await h.talk(), 'Hello');
    const other = join(h.p.home, '.koda/n', 'b'.repeat(h.p.namespace.length));
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, 'core-version'), '9.9.9-test\n');
    h.t.dialogs.confirmed = true;
    const { value } = await during(h, h.t.client.storage.wipe({ confirm: 'delete-all' }));
    expect(value.results).toContainEqual({ step: 'hosts', target: 'studio', ok: true });
    expect(existsSync(h.p.space)).toBe(false);
    expect(existsSync(join(other, 'core-version'))).toBe(true);
    expect(existsSync(join(h.p.home, '.koda/core/9.9.9-test'))).toBe(true);
    // Nobody starts it again behind the deletion.
    expect(h.p.starts()).toHaveLength(1);
  });
});
