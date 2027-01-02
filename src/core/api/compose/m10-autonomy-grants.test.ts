import { dirname } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeCanary } from '../../../../test/canaries';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import {
  automation,
  findIn,
  fire,
  give,
  indexOf,
  installRow,
  optIn,
  vaultOf,
} from './m10-autonomy-fixture';
import {
  connectAccount,
  fakeIssuer,
  grantRows,
  losePut,
  MANAGE,
} from './m10-autonomy-grants-fixture';
import { mirrorPair, said } from './m10-mirror-fixture';
import { uses, vendors } from './m10-mirror-mcp-fixture';
import { tokenAccount } from './m5-grants-fixture';

/** The grants of a host (L16 §5.11, L24b §5.33.3), with a vendor that is not real. */

const TIME = { timeout: 60_000 };
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));

async function withVendor(revocation: 'manual' | 'endpoint') {
  const issuer = fakeIssuer({ revocation });
  const { connections } = issuer;
  const h = await pair({ desktop: { connections }, host: { overrides: { connections } } });
  await optIn(h);
  const accountId = await connectAccount(h);
  const { integrations } = h.t.client;
  const [id, agentId] = ['gitlab', h.agentId as `agt_${string}`];
  await integrations.setAgentAccess({ id, agentId, access: 'read', askFirst: false });
  await integrations.setAccountAgents({ id, accountId, agentIds: [agentId] } as never);
  const authorize = () => integrations.authorizeHost({ id, accountId, hostId: h.p.id } as never);
  return { h, issuer, accountId, authorize };
}

describe.skipIf(process.platform === 'win32')('the copies of a host', TIME, () => {
  it('L16 §5.11: a token goes with the first automation that uses it and leaves with the last', async () => {
    const [id, tool, token] = ['vercel', 'vercel__list_projects', makeCanary()];
    const seen: string[] = [];
    vendors((request) => {
      const { pathname } = new URL(request.url);
      if (request.headers.get('authorization') !== `Bearer ${token}`)
        return new Response(null, { status: 401 });
      if (pathname === '/v2/user')
        return Response.json({ user: { id: 'one', username: 'tester', name: 'Tester' } });
      seen.push(pathname);
      return Response.json({ projects: [{ id: 'site', name: 'Site' }] });
    });
    const h = await pair({ full: true });
    await optIn(h);
    const { automations, hosts, integrations } = h.t.client;
    const agentId = h.agentId as `agt_${string}`;
    const accountId = await tokenAccount(h.t, id, token);
    await integrations.setAgentAccess({ id, agentId, access: 'read', askFirst: false });
    await integrations.setAccountAgents({ id, accountId, agentIds: [agentId] } as never);
    const made = await automation(h, { cron: '0 * * * *' });
    const install = () => automations.installOnHost({ id: made as never, hostId: h.p.id });
    await expect(install()).rejects.toMatchObject({ code: 'automation.not_installable' });
    const { value } = await integrations.setAllowOnHosts({ id, accountId, allow: true } as never);
    const { challenge } = value as { challenge: string };
    await integrations.setAllowOnHosts({ id, accountId, allow: true, challenge } as never);
    // "Allow on hosts" alone sends nothing.
    expect(grantRows(h)).toEqual([]);
    await install();
    await h.until(() => grantRows(h)).toMatchObject([{ account_id: accountId, status: 'active' }]);
    const entries = () => vaultOf(h).filter(({ kind }) => kind === 'integration');
    expect(entries()).toMatchObject([{ scope: JSON.stringify([made]) }]);
    await h.until(() => installRow(h, made)).toMatchObject({ state: 'installed' });

    await h.away();
    await h.load([uses(tool, { teamId: 'team' }), said('Done')]);
    expect((await fire(h, made, 1)).map(({ run }) => run)).toEqual(['completed']);
    expect(seen).toEqual(['/v9/projects']);
    expect(findIn(h.p.space, token)).toEqual([]);

    await h.back();
    await automations.uninstallFromHost({ id: made as never });
    await h.until(() => entries()).toEqual([]);
    // Koda cannot end the token at the vendor, so the person hears that the host had it.
    const [owed] = await hosts.owed({});
    expect(owed?.oauthGrants).toMatchObject([{ vendor: id, status: 'revoke_owed' }]);
  });
});

describe.skipIf(process.platform === 'win32')('the grants of a host', TIME, () => {
  it('L24b AC 68: a host gets a grant of its own and renews it with the desktop away', async () => {
    const { h, issuer, accountId, authorize } = await withVendor('endpoint');
    const id = await automation(h);
    const install = () => h.t.client.automations.installOnHost({ id: id as never, hostId: h.p.id });
    // Its agent uses an account that this host has no grant for.
    await expect(install()).rejects.toMatchObject({ code: 'automation.not_installable' });
    await authorize();
    // The first automation that needs it brings it there.
    expect(grantRows(h)).toMatchObject([{ account_id: accountId, status: 'push_owed' }]);
    expect(vaultOf(h).filter(({ kind }) => kind === 'integration')).toEqual([]);
    losePut(h);
    await install();
    await h.until(() => h.p.cores().current(h.p.id)).toBeUndefined();
    expect(grantRows(h)).toMatchObject([{ status: 'push_owed' }]);
    await h.back();
    await h.until(() => grantRows(h)[0]?.status).toBe('active');
    await h.until(() => installRow(h, id)).toMatchObject({ state: 'installed', last_error: null });
    const { id: grantId, vault_ref: ref, revoke_secret_ref: secret } = grantRows(h)[0]!;
    expect(vaultOf(h)).toContainEqual(expect.objectContaining({ ref, kind: 'integration' }));
    // One copy stays here, closed, and only so that the grant can be ended.
    const kept = h.t.db.prepare(
      "select 'secret://' || id from secrets where owner_kind = 'host' and owner_id = ?",
    );
    expect(kept.pluck().all(grantId)).toEqual([secret]);

    expect(vaultOf(h).find((entry) => entry.ref === ref)?.scope).toBe(JSON.stringify([id]));
    await h.away();
    await h.load([said('With an account'), said('And again')]);
    expect(issuer.asked()).toEqual([]);
    const runs = await fire(h, id, 2);
    expect(runs.map(({ run }) => run)).toEqual(['completed', 'completed']);
    const asked = issuer.asked();
    expect(asked.length).toBeGreaterThan(1);
    // A refresh token works once, so nobody used an old one.
    expect(new Set(asked).size).toBe(asked.length);
    expect(issuer.ended()).toEqual([]);
    expect(findIn(h.p.space, 'canary')).toEqual([]);
    expect(findIn(dirname(h.t.db.name), 'refresh-canary')).toEqual([]);

    const { value } = await h.t.client.hosts.abandon({ id: h.p.id, confirm: true });
    expect(value).toMatchObject({ revoked: [{ grantId, ok: true }] });
    expect(issuer.ended()).toEqual([`host:${h.p.id}`]);
  });

  it('L24b AC 82: a grant that the host lost is authorised again and never sent from the old copy', async () => {
    const { h, issuer, authorize } = await withVendor('endpoint');
    await authorize();
    await give(h, { cron: '0 0 1 1 *' });
    await h.until(() => grantRows(h)[0]?.status).toBe('active');
    const [old] = grantRows(h);
    await h.away();
    h.host.prepare('update host_vault set key_id = randomblob(16)').run();
    h.p.kill();
    await h.back();
    await h.until(() => indexOf(h).find(({ kind }) => kind === 'provider')?.state).toBe('present');
    expect(grantRows(h)).toMatchObject([{ id: old?.id, status: 'needs_reauthorize' }]);
    expect(vaultOf(h).map(({ kind }) => kind)).toEqual(['provider']);
    await authorize();
    await h.until(() => grantRows(h).at(-1)?.status).toBe('active');
    expect(grantRows(h).at(-1)?.id).not.toBe(old?.id);
    expect(issuer.asked()).toEqual([]);
  });

  it('L24b AC 112: a grant that only a person can end is listed after its account is gone', async () => {
    const { h, accountId, authorize } = await withVendor('manual');
    await authorize();
    await give(h, { cron: '0 0 1 1 *' });
    await h.until(() => grantRows(h)[0]?.status).toBe('active');
    const grantId = grantRows(h)[0]?.id ?? '';
    await h.away();
    const { hosts, integrations } = h.t.client;
    await integrations.disconnectAccount({ id: 'gitlab', accountId } as never);
    expect(h.t.db.prepare('select count(*) from integration_accounts').pluck().get()).toBe(0);
    const [owed] = await hosts.owed({});
    expect(owed?.oauthGrants).toEqual([
      {
        ...{ grantId, vendor: 'gitlab', accountLabel: 'Work', status: 'revoke_owed' },
        ...{ revocable: 'manual', manualUrl: MANAGE },
      },
    ]);
    await integrations.confirmHostGrantRevoked({ grantId } as never);
    expect((await hosts.owed({})).flatMap(({ oauthGrants }) => oauthGrants)).toEqual([]);
    // The entry on the host is still owed, and goes at the next link.
    await h.back();
    await h.until(() => vaultOf(h).map(({ kind }) => kind)).toEqual(['provider']);
    expect(await hosts.owed({})).toEqual([]);
  });
});
