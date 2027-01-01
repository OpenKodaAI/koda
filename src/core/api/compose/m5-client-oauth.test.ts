import { expect, it, onTestFinished } from 'vitest';
import { toKodaError } from '@koda/contracts/errors';
import { KODA_OAUTH_REDIRECTS } from '@koda/contracts/oauth';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import {
  name,
  requestEcho,
  expectEchoResult,
} from '../../../../test/fixtures/mcp-oauth/client-chat';
import {
  clientVendor,
  checked,
  checkProfile,
} from '../../../../test/fixtures/mcp-oauth/client-vendor';
import { tempDir } from '../../kernel/testing';
import {
  connectFakeOllama,
  createInProcessClient,
  fakeHostBridge,
  fakeOsUser,
  openTestCore,
  testKeyWrapper,
} from '../testing';
import { POLL } from './m4-fixture';
import { terminalRun } from './testing-run';

async function setup() {
  const vendor = await clientVendor();
  const { connections, requests } = vendor;
  onTestFinished(() => vendor.close());
  const provider = await startFakeProviderServer([...defaultRoutes]);
  onTestFinished(() => provider.close());
  const home = tempDir('oauth-home-');
  const data = tempDir('oauth-data-');
  onTestFinished(home.cleanup);
  onTestFinished(data.cleanup);
  function boot(clockStart?: number) {
    const t = openTestCore({}, data.path, {
      ...(clockStart === undefined ? {} : { clockStart }),
      storage: { osTmpDir: home.path },
      connections,
      guards: { scopes: { scopesOf: () => ['read', 'manage', 'chat'] } },
      ports: {
        hostBridge: fakeHostBridge({ 'vault.anchorRead': () => ({ unsupported: true }) }),
        keyWrapper: testKeyWrapper(),
        osUser: fakeOsUser({ homeDir: home.path }),
        network: { testProviderBase: provider.url },
      },
    });
    const { core } = t;
    core.markReady();
    for (const clientId of ['in-process', 'other'])
      core.recordClient('connected', { clientId, kind: 'desktop', principal: 'local-desktop' });
    const client = createInProcessClient(core);
    return {
      ...t,
      client,
      db: core.db.conn,
      mcp: client.mcp,
      other: createInProcessClient(core, 'local-desktop', 'other').mcp,
      remote: createInProcessClient(core, 'device:dev_01JF0000000000000000000000', 'remote').mcp,
    };
  }
  let current = boot();
  const { passphrase } = current;
  async function stop() {
    try {
      await current.core.drain('quit', POLL.timeout);
    } finally {
      current.close();
    }
    checkProfile(data.path, current.sink.records);
  }
  onTestFinished(stop);
  await current.client.vault.setup({ method: 'passphrase', passphrase });
  const { mcp, remote } = current;
  const { value: server } = checked(
    await mcp.createServer({
      name: 'vendor',
      transport: 'http',
      scope: { kind: 'workspace' },
      authKind: 'oauth',
      url: vendor.resource,
    }),
  );
  const { id, configHash } = server;
  expect(server).toMatchObject({ enabled: false, attention: 'consent' });
  expect(checked(await remote.consent({ id, configHash }).catch(toKodaError))).toMatchObject({
    code: 'rpc.forbidden',
  });
  expect(checked(await mcp.startAuth({ serverId: id }).catch(toKodaError))).toMatchObject({
    code: 'mcp.consent_required',
  });
  expect(requests).toHaveLength(0);
  expect(checked(await mcp.consent({ id, configHash })).value.attention).toBe('auth');
  async function authStates(value: { flowId: string }) {
    const states = [];
    for await (const frame of await current.mcp.authFlow(value)) {
      checked(frame);
      if (frame.type === 'items') states.push(...frame.items.map((item) => item.state));
    }
    return states;
  }
  async function signIn() {
    const { value } = checked(await current.mcp.startAuth({ serverId: id }));
    const states = await authStates(value);
    expect(states).toEqual([
      'discovering',
      'registering',
      'awaiting-browser',
      'exchanging',
      'completed',
    ]);
    expect(requests.at(-1)?.resource).toBe(vendor.resource);
    expect(vendor.data.pkce).toBe(true);
    expect(checked(await current.mcp.getServer({ id })).attention).toBeUndefined();
  }
  return {
    ...current,
    id,
    vendor,
    requests,
    signIn,
    authStates,
    url: provider.url,
    async restart() {
      const next = current.clock.now() + 1000;
      await stop();
      current = boot(next);
      await current.client.vault.unlock({ passphrase });
      return current;
    },
  };
}

it('L15 AC 7, L15 AC 28, L15 AC 36 and L03 AC 45: only the initiating desktop window controls a loopback CIMD flow', async () => {
  const { vendor, id, mcp, other, remote, signIn, authStates } = await setup();
  vendor.data.cimd = true;
  vendor.data.pauseBrowser = true;
  const { value } = checked(await mcp.startAuth({ serverId: id }));
  await expect.poll(() => vendor.data.clientId, POLL).toBe(vendor.connections.testCimdUrl);
  expect(checked(await remote.startAuth({ serverId: id }).catch(toKodaError))).toMatchObject({
    code: 'rpc.forbidden',
  });
  expect(checked(await other.authFlow(value).catch(toKodaError))).toMatchObject({
    code: 'mcp.oauth_flow_not_found',
  });
  expect(checked(await other.cancelAuth(value).catch(toKodaError))).toMatchObject({
    code: 'mcp.oauth_flow_not_found',
  });
  checked(await mcp.cancelAuth(value));
  expect((await authStates(value)).at(-1)).toBe('cancelled');
  expect(vendor.data.resources).toEqual([]);
  vendor.data.pauseBrowser = false;
  vendor.data.checkState = true;
  await signIn();
  expect(vendor.missingState).toEqual([400, 400]);
  expect(vendor.data.invalidStateStatus).toBe(400);
  expect(vendor.data.registers).toBe(0);
  expect(vendor.data.resources).toEqual([vendor.resource]);
});

type Desktop = Awaited<ReturnType<typeof setup>>;
async function reviewAndRequest({ mcp, client, id, url }: Desktop) {
  const { value: preview } = checked(await mcp.previewTools({ id }));
  expect(preview.tools).toMatchObject([{ name: 'echo', exposedName: name }]);
  const enable = (toolsHash: string) => mcp.setEnabled({ id, enabled: true, toolsHash });
  expect(checked(await enable('0'.repeat(64)).catch(toKodaError))).toMatchObject({
    code: 'mcp.hash_stale',
  });
  expect(checked(await enable(preview.toolsHash)).value.enabled).toBe(true);
  return requestEcho(client, await connectFakeOllama(client, url), POLL.timeout);
}

it('L15 AC 8, L15 AC 11, L15 AC 12, L15 AC 13 and L15 AC 42: reconnect, refresh on a model call, recover and remove a DCR grant', async () => {
  const f = await setup();
  const { id, db, vendor, signIn } = f;
  await signIn();
  const grant = db.prepare('SELECT id FROM mcp_oauth_grants WHERE server_id=?').pluck();
  const first = grant.get(id);
  expect(first).toBeTypeOf('string');
  await signIn();
  expect(grant.get(id)).toBeTypeOf('string');
  expect(grant.get(id)).not.toBe(first);
  expect(db.prepare("SELECT seq FROM events WHERE name='mcp.auth_completed'").all()).toHaveLength(
    2,
  );
  expect(vendor.data.registers).toBe(1);
  expect(vendor.data.redirects).toEqual(KODA_OAUTH_REDIRECTS);
  const run = await reviewAndRequest(f);
  expect(vendor.data.calls).toBe(0);
  vendor.data.rejectOnce = true;
  checked(await run.approve());
  expect(await terminalRun(f.core, run.runId, AbortSignal.timeout(POLL.timeout))).toBe('completed');
  expect(vendor.data.calls).toBe(1);
  expect(vendor.data.refreshes).toBe(1);
  expectEchoResult(await run.calls());
  f.core.db.write(({ conn }) =>
    conn.prepare("UPDATE mcp_oauth_grants SET status='refreshing' WHERE server_id=?").run(id),
  );
  const next = await f.restart();
  expect(next.db.prepare('SELECT status FROM mcp_oauth_grants').pluck().get()).toBe('valid');
  expect(vendor.data.refreshes).toBe(1);
  expect(checked(await next.mcp.start({ id })).value.status).toBe('running');
  expect(vendor.data.refreshes).toBe(2);
  expect(vendor.data.resources).toEqual(Array(4).fill(vendor.resource));
  checked(await next.mcp.removeServer({ id }));
  expect(vendor.data.revokes).toBe(2);
  expect(vendor.data.deletes).toBe(1);
  expect(next.db.prepare('SELECT id FROM mcp_oauth_grants').all()).toEqual([]);
  expect(checked(await next.mcp.listServers({})).items).toEqual([]);
});

it('L15 AC 43: a 403 waits for local sign-in and never repeats the tool automatically', async () => {
  const f = await setup();
  const { vendor, db, client, id, requests } = f;
  await f.signIn();
  const run = await reviewAndRequest(f);
  vendor.data.insufficientScope = true;
  checked(await run.approve());
  const status = db.prepare('SELECT status FROM runs WHERE id=?').pluck();
  await expect.poll(() => status.get(run.runId), POLL).toBe('waiting_input');
  const items = async () =>
    checked(await client.inbox.list({ filter: 'all', showRead: false })).items.filter(
      (item) => item.href === '/integrations?mcp=' + id,
    );
  expect(await items()).toMatchObject([{ title: { key: 'mcp.auth_required' } }]);
  expect(checked(await f.remote.startAuth({ serverId: id }).catch(toKodaError))).toMatchObject({
    code: 'rpc.forbidden',
  });
  expect(status.get(run.runId)).toBe('waiting_input');
  expect(requests).toHaveLength(1);
  vendor.data.insufficientScope = false;
  vendor.data.scope = 'read write';
  await f.signIn();
  expect(requests.at(-1)?.scope.sort()).toEqual(['read', 'write']);
  expect(await terminalRun(f.core, run.runId, AbortSignal.timeout(POLL.timeout))).toBe('completed');
  expect(await items()).toEqual([]);
  expect(vendor.data.calls).toBe(0);
  expect(vendor.data.refreshes).toBe(0);
  expect(
    db
      .prepare(
        "SELECT type,principal FROM session_events WHERE run_id=? AND json_extract(payload,'$.kind')='sign_in' ORDER BY seq",
      )
      .all(run.runId),
  ).toEqual([
    { type: 'input.requested', principal: 'system' },
    { type: 'input.answered', principal: 'local-desktop' },
  ]);
  checked(await run.calls());
});
