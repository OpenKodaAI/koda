import { expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { writeFileSync, existsSync, realpathSync } from 'node:fs';
import { statedEffort } from '../../catalogue';
import { createProviders } from '../../providers';
import { modelRefsOverDb } from '../../agents';
import { migratedTestDb } from '../../db/testing';
import { caller } from './fixture';
import { installFixture, kind } from './install-fixture';

const current = installFixture(migratedTestDb);

it.skipIf(process.platform === 'win32')(
  'L05 AC 17 bind ACP trust to the reviewed command and arguments',
  async () => {
    const { t, installs, peer } = current();
    const cmd = peer();
    const { value: agent } = await installs.service.addAcpAgent(
      { name: 'My Agent', command: cmd, args: ['a'] },
      caller,
    );
    const custom = `acp:acp_${agent.id.slice(4)}` as const;
    const entries = async (principal: 'local-desktop' | 'device:test') =>
      (await installs.service.list({}, { ...caller, principal })).find(
        (entry) => entry.kind === custom,
      );
    expect((await entries(caller.principal))?.acpAgent).toEqual(agent);
    expect(await entries('device:test')).not.toHaveProperty('acpAgent');
    await expect(installs.service.detect({ kind: custom }, caller)).rejects.toMatchObject({
      code: 'runtime.blocked_by_policy',
    });
    const request = { id: agent.id, reviewHash: agent.reviewHash };
    expect((await installs.service.trustAcpAgent(request, caller)).value.trusted).toBe(true);
    t.db.conn.prepare("update acp_agents set args_json='[]' where id=?").run(agent.id);
    await expect(installs.service.trustAcpAgent(request, caller)).rejects.toMatchObject({
      code: 'runtime.ack_stale',
    });
    await expect(installs.service.detect({ kind: custom }, caller)).rejects.toMatchObject({
      code: 'runtime.blocked_by_policy',
    });
  },
);
it.skipIf(process.platform === 'win32')(
  'L05 AC 12 Google ACP login cannot reuse a system identity or launch without a vault key',
  async () => {
    const { installs, peer } = current();
    const { value: agent } = await installs.service.addAcpAgent(
      { name: 'Gemini', command: peer() },
      caller,
    );
    await installs.service.trustAcpAgent({ id: agent.id, reviewHash: agent.reviewHash }, caller);
    await expect(
      installs.service.detect({ kind: `acp:acp_${agent.id.slice(4)}` }, caller),
    ).rejects.toMatchObject({ code: 'runtime.blocked_by_policy' });
  },
);
it.skipIf(process.platform === 'win32')(
  'L04 AC 19 removal after restore never deletes an unauthenticated config path',
  async () => {
    const { t, installs, peer, detect, flag, login } = current();
    peer();
    await detect();
    await flag();
    const id = await login();
    const config = join(realpathSync(t.dir), 'runtimes', kind, id);
    expect(existsSync(config)).toBe(true);
    t.db.conn.prepare('delete from runtime_authorizations where id=?').run(id);
    expect(() => installs.facts(id, null)).toThrow();
    t.db.write((tx) => {
      installs.providers.remove(tx, id);
      tx.conn
        .prepare(
          'update provider_connections set default_credential_id=null where default_credential_id=?',
        )
        .run(id);
      tx.conn.prepare('delete from provider_credentials where id=?').run(id);
    });
    expect(existsSync(config)).toBe(true);
  },
);
it.skipIf(process.platform === 'win32')(
  'L04 AC 20 L04 AC 25 L05 AC 5 attaches a CLI login through Providers, and only where the vendor has a program for it',
  async () => {
    const { t, deps, secrets, installs, peer, detect, flag } = current();
    const network = vi.fn(() => {
      throw new Error('unexpected provider request');
    });
    const p = createProviders({
      ...t,
      events: deps.events,
      bus: deps.bus,
      agents: modelRefsOverDb(t),
      secrets: secrets.store,
      secretInfo: secrets.info,
      net: {
        probe: network,
        listModels: network,
        openRouterKey: network,
        pull: network,
        discoverLocal: async () => [],
        keyOrigin: network,
        checkBaseUrl: network,
      },
      catalogue: { lookup: () => null, stated: statedEffort, onRefreshed: () => vi.fn() },
      prices: { current: () => null },
      settings: { testTimeoutSeconds: () => 20 },
      defaults: {
        onModelsUsable: vi.fn(),
        onFirstConnected: vi.fn(),
        onConnectionRemoved: vi.fn(),
        onModelsWithdrawn: vi.fn(),
      },
      jobs: {
        enqueue: network,
        snapshot: network,
        get: network,
        onChange: () => vi.fn(),
        register: vi.fn(),
        poke: vi.fn(),
        cancel: vi.fn(),
      },
    });

    p.start({ safeMode: false });
    try {
      const provision = p.attachCli(installs.providers);
      const ollama = p.directory.connections().find((c) => c.brand === 'ollama');
      const anthropic = p.directory.connections().find((c) => c.brand === 'anthropic');
      if (!ollama || !anthropic) throw new Error('missing seed');
      const add = (connectionId: string) =>
        provision.addCredential({ connectionId, kind: 'cli', label: 'work' }, caller);
      await expect(add(ollama.id)).rejects.toMatchObject({
        code: 'provider.subscription_unsupported',
      });
      peer();
      await detect();
      await flag();
      const credential = await add(anthropic.id);
      expect(credential.value).toMatchObject({ kind: 'cli', isDefault: true, status: 'ok' });
      expect(
        p.directory
          .models(anthropic.id)
          .map((m) => m.slug)
          .sort(),
      ).toEqual(['haiku', 'opus', 'sonnet']);
      const view = () => p.facade.list({}, caller).find((r) => r.id === anthropic.id);
      expect(view()).toMatchObject({
        usageState: 'unknown',
        auth: 'subscription',
        status: 'connected',
      });
      p.recordAuthFailure(credential.value.id);
      expect(view()?.status).not.toBe('connected');
      expect(network).not.toHaveBeenCalled();
      await expect(installs.prepare(credential.value.id, null)).rejects.toMatchObject({
        code: 'provider.cli_signed_out',
      });
    } finally {
      p.stop();
      await p.settled();
    }
  },
);
it('L05 AC 12 L05 AC 17 interactive ACP login requires the advertised terminal method and never accepts a startup override', async () => {
  const { dir, installs, terminal } = current();
  const script = join(dir.path, 'terminal.cjs');
  const peerScript = (env: boolean) =>
    writeFileSync(
      script,
      `
 const lines=require('node:readline').createInterface({input:process.stdin});
 lines.on('line',line=>{
 const {method,id,params}=JSON.parse(line);
 if(method==='initialize'&&params.clientCapabilities.auth.terminal)console.log(JSON.stringify({id,result:{protocolVersion:1,authMethods:[{id:'sign-in',type:'terminal',name:'Sign in',args:['auth','login'],env:${env ? "{PATH:'bad'}" : '{}'}}]}}));
 else if(method==='session/new')console.log(JSON.stringify({id,error:{code:-32000}}));
 else process.exit(1);
 });
`,
    );
  peerScript(true);
  const { value: agent } = await installs.service.addAcpAgent(
    { name: 'Terminal', command: process.execPath, args: [script] },
    caller,
  );
  await installs.service.trustAcpAgent({ id: agent.id, reviewHash: agent.reviewHash }, caller);
  const runtime = `acp:acp_${agent.id.slice(4)}` as const;
  await installs.service.detect({ kind: runtime }, caller);
  await installs.service.setFlag({ kind: 'acp', enabled: true, disclosureVersion: 1 }, caller);
  const {
    value: { credentialId },
  } = await installs.service.addLogin({ runtime, isolated: true }, caller);
  await expect(installs.service.signIn({ credentialId }, caller)).rejects.toMatchObject({
    code: 'runtime.blocked_by_policy',
  });
  expect(terminal).not.toHaveBeenCalled();
  const available = async () =>
    (await installs.service.list({}, caller)).find((entry) => entry.kind === runtime)
      ?.loginAvailable;
  expect(await available()).toBe(false);
  peerScript(false);
  await installs.service.signIn({ credentialId }, caller);
  expect(await available()).toBe(true);
  expect(terminal.mock.calls[0]?.[0].argv).toEqual([agent.command, script, 'auth', 'login']);
});
