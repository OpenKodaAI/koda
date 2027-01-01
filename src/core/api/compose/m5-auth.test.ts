import { expect, it, onTestFinished, vi } from 'vitest';
import { harness } from '../../../../test/fixtures/mcp-launch/harness';
import { desktop } from '../../../../test/fixtures/mcp-launch/testing';
import { localMcpVendor } from '../../../../test/fixtures/mcp-oauth/vendor';
import { createIntegrationCatalogue } from '../../integrations';
import {
  createMcpDialer,
  createMcpLauncher,
  type LaunchManager,
  type McpAuthorizationDeps,
} from '../../mcp';
import { KodaError } from '../../kernel';
import { buildMcpAuth } from './m5-auth';
import type { CoreOverrides } from './types';

async function setup() {
  const h = await harness();
  const vendor = await localMcpVendor();
  const catalogue = createIntegrationCatalogue();
  const accountDraft = vi.fn<NonNullable<McpAuthorizationDeps['accountDraft']>>(async () => {
    throw new KodaError('rpc.forbidden');
  });
  const resolver = vi.fn(async () => ['127.0.0.1']);
  function boot(overrides: CoreOverrides) {
    const k = { ...h, overrides, ports: { network: { resolver } } };
    const launcher = (): LaunchManager => launch;
    const binding = buildMcpAuth(k, { launcher, catalogue, accountDraft, secrets: h.vault });
    const { auth, transport } = binding;
    const stepUp = vi.fn();
    const dialer = createMcpDialer({
      version: 'test',
      clock: h.clock,
      transport,
      headers: auth.headers,
      refresh: auth.refresh,
      checkChallenge: auth.checkChallenge,
      stepUp,
    });
    const launch = createMcpLauncher({ ...h, authorization: auth, transport, dialer });
    return {
      launch,
      auth,
      transport,
      stepUp,
      async stop() {
        await launch.close();
        await binding.close();
      },
    };
  }
  const overrides = { connections: vendor.connections };
  let current = boot(overrides);
  onTestFinished(async () => {
    await current.stop();
    await vendor.close();
    await h.cleanup();
  });
  const { value: server } = await current.launch.createServer(
    {
      name: 'vendor',
      transport: 'http',
      scope: { kind: 'workspace' },
      authKind: 'oauth',
      url: vendor.resource,
    },
    desktop,
  );
  const owner = { serverId: server.id };
  const target = { owner, resource: vendor.resource };
  async function terminal(input: Parameters<typeof current.auth.startAuth>[0] = owner) {
    const { value } = await current.auth.startAuth(input, desktop);
    const states = [];
    for await (const frame of await current.auth.authFlow(value, desktop))
      if (frame.type === 'items') states.push(...frame.items);
    return states.at(-1);
  }
  async function complete() {
    expect(await terminal()).toEqual({ state: 'completed' });
  }
  return {
    ...current,
    h,
    vendor,
    owner,
    target,
    server,
    complete,
    terminal,
    resolver,
    accountDraft,
    catalogue,
    consent: () =>
      current.launch.consent({ id: server.id, configHash: server.configHash }, desktop),
    async restart(options: CoreOverrides = overrides) {
      await current.stop();
      current = boot(options);
      return current;
    },
  };
}

it('L15 AC 7, L15 AC 8, L15 AC 11, L15 AC 12, L15 AC 13 and L15 AC 42 bind reviewed DCR and PKCE to real SDK dispatch across manager restarts', async () => {
  const f = await setup();
  await expect(f.auth.startAuth(f.owner, desktop)).rejects.toMatchObject({
    code: 'mcp.consent_required',
  });
  await f.consent();
  await f.complete();
  expect(f.vendor.data.registers).toBe(1);
  expect(f.vendor.data.pkce).toBe(true);
  const rejected = await f.auth.headers(f.target);
  await Promise.all(Array.from({ length: 10 }, () => f.auth.refresh(f.target, rejected)));
  expect(f.vendor.data.refreshes).toBe(1);
  f.h.db.write(({ conn }) => conn.exec("UPDATE mcp_oauth_grants SET status='refreshing'"));
  const { auth, launch } = await f.restart();
  await expect(
    auth.headers({ ...f.target, resource: f.vendor.origin + '/other' }),
  ).rejects.toMatchObject({ code: 'mcp.oauth_resource_mismatch' });
  const lease = await launch.acquire(f.server.id, 'preview');
  try {
    f.vendor.data.rejectOnce = true;
    expect((await lease.peer.client.listTools()).tools.map((t) => t.name)).toEqual(['echo']);
    expect(f.vendor.data.refreshes).toBe(3);
    expect(f.vendor.data.resources).toEqual(Array(4).fill(f.vendor.resource));
    const result = await lease.peer.client.callTool({
      name: 'echo',
      arguments: { text: 'roundtrip' },
    });
    expect(result.content).toEqual([{ type: 'text', text: 'roundtrip' }]);
    expect(f.vendor.data.calls).toBe(1);
  } finally {
    lease.release();
  }
  await launch.invalidate(f.server.id);
  f.vendor.data.scope = 'read write';
  await f.complete();
  expect(f.h.db.conn.prepare('SELECT scope FROM mcp_oauth_grants').pluck().get()).toBe(
    'read write',
  );
  await launch.removeServer({ id: f.server.id }, desktop);
  expect(f.vendor.data.revokes).toBeGreaterThanOrEqual(2);
  expect(f.vendor.data.deletes).toBe(1);
  await expect(auth.headers(f.target)).rejects.toMatchObject({ code: 'mcp.auth_required' });
});

it('L15 AC 7, L15 AC 28 and L15 AC 36 bind test CIMD and cancellation to one client', async () => {
  const f = await setup();
  await f.consent();
  f.vendor.data.cimd = true;
  f.vendor.data.pauseBrowser = true;
  const { value } = await f.auth.startAuth(f.owner, desktop);
  await vi.waitFor(() => expect(f.vendor.data.clientId).toBe(f.vendor.connections.testCimdUrl));
  await expect(f.auth.cancelAuth(value, { ...desktop, clientId: 'other' })).rejects.toMatchObject({
    code: 'mcp.oauth_flow_not_found',
  });
  await f.auth.cancelClient(desktop.clientId);
  await expect(f.auth.headers(f.target)).rejects.toMatchObject({ code: 'mcp.auth_required' });
  f.vendor.data.pauseBrowser = false;
  f.vendor.data.checkState = true;
  await f.complete();
  expect(f.vendor.data.invalidStateStatus).toBe(400);
  expect(f.vendor.data.registers).toBe(0);
});

it('L03 AC 45 and L15 AC 36 deny outside traffic before resolving destinations or opening a browser', async () => {
  const f = await setup();
  await f.consent();
  f.vendor.data.prm = 'https://outside.invalid/prm';
  expect(await f.terminal()).toMatchObject({ state: 'failed', error: { code: 'net.unreachable' } });
  expect(f.vendor.data.clientId).toBe('');
  const { transport, launch } = await f.restart({});
  await expect(launch.searchRegistry({ query: 'empty' }, desktop)).rejects.toMatchObject({
    code: 'mcp.registry_unreachable',
  });
  await expect(
    transport.send(new Request('https://outside.invalid'), {
      kind: 'runtime',
      origins: ['https://outside.invalid'],
      maxBytes: 100,
    }),
  ).rejects.toMatchObject({ code: 'net.unreachable' });
  await expect(
    transport.checkOAuth(f.vendor.resource, { kind: 'mcp-oauth', allowedOrigins: [] }),
  ).rejects.toMatchObject({ code: 'net.unreachable' });
  expect(f.resolver).not.toHaveBeenCalled();
});

it('L15 AC 11 prevents a managed server or unrelated draft from claiming another grant', async () => {
  const f = await setup();
  await f.consent();
  const accountId = f.h.ids.next('acc');
  f.h.db.write(({ conn }) => {
    conn
      .prepare(
        "INSERT INTO integration_accounts(id,integration_id,external_id,name,handle,auth_method,connected_at) VALUES (?,'fixture','external','n','h','oauth-mcp',0)",
      )
      .run(accountId);
    conn
      .prepare("UPDATE mcp_servers SET origin='integration',integration_account_id=? WHERE id=?")
      .run(accountId, f.server.id);
  });
  await expect(f.auth.startAuth(f.owner, desktop)).rejects.toMatchObject({ code: 'rpc.forbidden' });
  const entry = f.catalogue
    .entries()
    .find((e) => e.auth.some((method) => method.type === 'oauth-mcp'));
  if (!entry) throw new KodaError('integrations.not_found');
  f.accountDraft.mockResolvedValue({
    owner: { accountId: f.h.ids.next('acc') },
    entry,
    resource: f.vendor.resource,
  });
  await expect(
    f.auth.startAuth({ accountDraft: { integrationId: entry.id, accountId } }, desktop),
  ).rejects.toMatchObject({ code: 'rpc.forbidden' });
  f.accountDraft.mockResolvedValue({ owner: { accountId }, entry, resource: f.vendor.resource });
  await expect(
    f.auth.startAuth({ accountDraft: { integrationId: entry.id } }, desktop),
  ).rejects.toMatchObject({ code: 'rpc.forbidden' });
  f.accountDraft.mockResolvedValue({
    owner: { accountId: f.h.ids.next('acc') },
    entry: { ...entry, mcp: { url: f.vendor.resource } },
    resource: f.vendor.resource,
  });
  expect(await f.terminal({ accountDraft: { integrationId: entry.id } })).toMatchObject({
    state: 'failed',
    error: { code: 'mcp.oauth_resource_mismatch' },
  });
  expect(f.vendor.data.registers).toBe(0);
});

it('L15 AC 40 and L15 AC 43 exercise preview elicitation and step-up on the authenticated wire', async () => {
  const f = await setup();
  await f.consent();
  await f.complete();
  const lease = await f.launch.acquire(f.server.id, 'preview');
  try {
    f.vendor.data.tools.push('additional');
    const tools = await lease.peer.client.listTools();
    expect(tools.tools.map((t) => t.name)).toContain('additional');
    f.vendor.data.elicit = true;
    const result = await lease.peer.client.callTool({
      name: 'echo',
      arguments: { text: 'prompt' },
    });
    expect(result.content).toEqual([{ type: 'text', text: 'cancel' }]);
    const before = f.vendor.data.calls;
    f.vendor.data.insufficientScope = true;
    await expect(
      lease.peer.client.callTool({ name: 'echo', arguments: { text: 'step-up' } }),
    ).rejects.toThrow();
    expect(f.stepUp).toHaveBeenCalledTimes(1);
    expect(f.stepUp).toHaveBeenCalledWith({
      ...f.target,
      peer: { serverId: f.server.id, configHash: f.server.configHash },
      scopes: ['write'],
    });
    expect(f.vendor.data.calls).toBe(before);
  } finally {
    f.vendor.data.insufficientScope = false;
    lease.release();
  }
});
