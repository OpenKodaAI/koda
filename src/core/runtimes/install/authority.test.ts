import { it, expect, onTestFinished, vi } from 'vitest';
import { writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { migratedTestDb } from '../../db/testing';
import { tempDir } from '../../kernel/testing';
import { createLocalWorkspace } from '../../workspace';
import { createRuntimeInstalls } from './index';
import { caller, fixture } from './fixture';
import { registry } from './registry';
import { mediationFor } from './detection';
import type { ExternalStart } from '../ports';

it('L05 AC 18 preserves tested HTTP hooks and suppresses unsupported hooks across platforms', () => {
  const entry = registry['claude-cli'];
  const flag = '--permission-prompt-tool';
  expect(mediationFor('claude-cli', entry, true, flag)).toBe('helper');
  expect(mediationFor('claude-cli', { ...entry, bridgeTokenVia: 'env' }, true, flag)).toBe(
    'http-hook',
  );
  expect(mediationFor('claude-cli', entry, false, flag)).toBe('none');
  expect(mediationFor('claude-cli', entry, true, '--effort')).toBe('none');
  expect(mediationFor('claude-cli', { ...entry, mediation: 'none' }, true, flag)).toBe('none');
  expect(mediationFor('codex', registry.codex, true, '')).toBe('handler');
});
async function setup() {
  const t = migratedTestDb(),
    dir = tempDir();
  const { deps, secrets } = await fixture(t, dir, vi.fn());
  const notice = vi.fn();
  deps.notice = notice;
  deps.registry = structuredClone(registry);
  const api = createRuntimeInstalls(deps);
  onTestFinished(() => {
    api.close();
    secrets.close();
    dir.cleanup();
    t.close();
  });
  return { t, dir, deps, secrets, api, notice };
}
function start(
  t: ReturnType<typeof migratedTestDb>,
  credentialId: string,
  installation: ExternalStart['installation'],
): ExternalStart {
  return {
    sessionId: t.ids.next('ses'),
    agentId: t.ids.next('agt'),
    credentialId,
    installation,
    cwd: t.dir,
    hostId: null,
    drive: 'local',
    workspace: createLocalWorkspace({
      clock: t.clock,
      guard: () => 'ok',
      sandbox: 'unavailable',
      trashDir: join(t.dir, 'trash'),
      token: t.ids.ulid,
    }),
    model: { slug: 'model', effort: null },
    permissionMode: 'ask',
    instructions: '',
    bridge: null,
    signal: new AbortController().signal,
  };
}
const kind = 'claude-cli';
it.skipIf(process.platform === 'win32')(
  'L05 AC 13 a registry block overrides prior acceptance and raises a notice',
  async () => {
    const { api, deps, dir, notice } = await setup();
    const command = join(dir.path, 'checked');
    writeFileSync(command, '#!/bin/sh\necho 2.1.351\n', { mode: 0o700 });
    const [path] = deps.grants.grant([{ kind: 'file', path: command }], caller.clientId);
    if (!path || !deps.registry) throw new Error('fixture');
    await api.service.setPath({ kind, path }, caller);
    await api.service.setFlag({ kind, enabled: true, disclosureVersion: 1 }, caller);
    expect((await api.service.list({}, caller))[0]?.flagEnabled).toBe(true);
    deps.registry[kind].disclosureVersion++;
    expect((await api.service.list({}, caller))[0]?.flagEnabled).toBe(false);
    deps.registry[kind].blocked = true;
    api.start();
    expect(notice).toHaveBeenCalledWith('runtime.blocked_by_policy', kind, null);
    expect(deps.settings.get('runtimes.claudeCli')).toBe(false);
    await expect(
      api.service.addLogin({ runtime: kind, isolated: true }, caller),
    ).rejects.toMatchObject({ code: 'runtime.blocked_by_policy' });
  },
);
it('L05 AC 12 L05 AC 17 L05 AC 35 uses only a reviewed vault key and isolated home on the real ACP peer', async () => {
  const { t, api, secrets, dir, deps } = await setup();
  const peer = join(dir.path, 'peer.cjs');
  writeFileSync(
    peer,
    `
 const lines=require('node:readline').createInterface({input:process.stdin});
 lines.on('line',line=>{
 const {method,id}=JSON.parse(line);
 if(!process.env.GEMINI_API_KEY||process.env.XDG_CACHE_HOME!==process.env.HOME)process.exit(1);
 if(method==='initialize')console.log(JSON.stringify({id,result:{protocolVersion:1,authMethods:[{id:'oauth-personal'}]}}));
 else if(method==='session/new')console.log(JSON.stringify({id,result:{sessionId:'s'}}));
 else process.exit(2);
 });
 `,
  );
  const {
    value: { requestId },
  } = await secrets.api.createForm(
    {
      purposeKey: 'test',
      target: { kind: 'provider-credential' },
      fields: [
        { kind: 'secret', label: 'Test', name: 'key', secretKind: 'api-key', required: true },
      ],
    },
    caller.principal,
    caller.clientId,
  );
  await secrets.api.submitForm(
    { requestId, values: { key: t.ids.ulid() } },
    caller.principal,
    caller.clientId,
  );
  const input = {
    name: 'Gemini',
    command: process.execPath,
    args: [peer],
    env: [{ key: 'GEMINI_API_KEY', secretFormId: requestId }],
  };
  const { value: agent } = await api.service.addAcpAgent(input, caller);
  expect(agent.env).toEqual(['GEMINI_API_KEY']);
  expect(JSON.stringify(agent)).not.toContain('secret://');
  const runtime = `acp:acp_${agent.id.slice(4)}` as const;
  await api.service.trustAcpAgent({ id: agent.id, reviewHash: agent.reviewHash }, caller);
  await api.service.detect({ kind: runtime }, caller);
  await api.service.setFlag({ kind: 'acp', enabled: true, disclosureVersion: 1 }, caller);
  await expect(api.service.addLogin({ runtime, isolated: false }, caller)).rejects.toMatchObject({
    code: 'runtime.blocked_by_policy',
  });
  const {
    value: { credentialId },
  } = await api.service.addLogin({ runtime, isolated: true }, caller);
  const request = start(t, credentialId, runtime);
  const owners = new Set<string>();
  const resolve = deps.secrets.resolveForSpawn;
  deps.secrets.resolveForSpawn = (refs, options) => {
    owners.add('child:' + options.childId);
    return resolve(refs, options);
  };
  let released = 0;
  const release = deps.redactor.release;
  deps.redactor.release = (id) => {
    owners.delete(id);
    released++;
    release(id);
  };
  const launch = await api.launch('acp', request);
  const second = await api.launch('acp', { ...request, agentId: t.ids.next('agt') });
  expect(owners.size).toBe(2);
  await api.launch('acp', request, null);
  expect(owners.size).toBe(2);
  second.releaseChild();
  second.releaseChild();
  expect(owners.size).toBe(1);
  expect(released).toBe(1);
  expect(launch.runtimeEnvKeys).toEqual(['GEMINI_API_KEY']);
  expect(launch.env.XDG_STATE_HOME).toBe(launch.env.HOME);
  expect(launch.env.NOT_ALLOWED).toBeUndefined();
  expect(launch.argv).toEqual([agent.command, peer]);
  launch.releaseChild();
  expect(owners.size).toBe(0);
  expect(released).toBe(2);
  const home = launch.env.HOME;
  if (!home) throw new Error('missing isolated home');
  t.db.write((tx) => {
    api.providers.remove(tx, credentialId);
    tx.conn.prepare('delete from provider_credentials where id=?').run(credentialId);
  });
  expect(existsSync(home)).toBe(false);
  await expect(api.launch('acp', request)).rejects.toMatchObject({ code: 'provider.not_found' });
});

it('L05 AC 13 a planted supported projection alone cannot authorize the installation', async () => {
  const { api, t } = await setup();
  t.db.conn
    .prepare(
      "insert into runtime_installs (host_id,kind,path,supported,platform,detected_at) values('hst_local',?,'unreviewed',1,'linux',0)",
    )
    .run(kind);
  await expect(
    api.service.setFlag({ kind, enabled: true, disclosureVersion: 1 }, caller),
  ).rejects.toMatchObject({ code: 'runtime.version_unsupported' });
});

it.skipIf(process.platform === 'win32')(
  'L05 AC 4 L05 AC 43 a removed user executable never falls back to a different program on PATH',
  async () => {
    const { api, deps, dir } = await setup();
    const command = join(dir.path, 'manual'),
      other = join(dir.path, 'claude');
    for (const path of [command, other])
      writeFileSync(path, '#!/bin/sh\necho 2.1.351\n', { mode: 0o700 });
    const [path] = deps.grants.grant([{ kind: 'file', path: command }], caller.clientId);
    if (!path) throw new Error('fixture');
    await api.service.setPath({ kind, path }, caller);
    const { unlinkSync } = await import('node:fs');
    unlinkSync(command);
    await api.service.detect({ kind }, caller);
    const result = await api.service.detect({ kind }, caller);
    expect(result.value[0]?.installed).toBe(false);
  },
);
import { allowedAcpEnvName } from './index';
it('L05 AC 17 keeps the approved names separate from system and loader variables', () => {
  for (const bad of [
    'COPILOT_CONNECTION_TOKEN',
    'NODE_OPTIONS',
    'SystemRoot',
    'comspec',
    'PROMPT_COMMAND',
    'PATH',
    'home',
    'DyLd_INSERT_LIBRARIES',
    'NPM_CONFIG_PREFIX',
    'XDG_DATA_HOME',
    'KODA_HOME',
    '__proto__',
    'Npm_Config_Cache',
    'npm_config_cache',
    'windir',
    'ELECTRON_RUN_AS_NODE',
    'Bash_ENV',
    'uv_cache_dir',
    'BAD-NAME',
    'FOO=BAR',
  ])
    expect(allowedAcpEnvName(bad)).toBe(false);
  expect(allowedAcpEnvName('GEMINI_API_KEY')).toBe(true);
});
