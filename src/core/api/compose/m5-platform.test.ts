import { mkdir, writeFile, realpath, symlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { expect, it, vi, onTestFinished } from 'vitest';
import { desktop } from '../../../../test/fixtures/mcp-launch/testing';
import { harness } from '../../../../test/fixtures/mcp-launch/harness';
import { createMcpLauncher, createMcpDialer, managedRuntimePin } from '../../mcp';
import type { SpawnRequest } from '../../processes';
import { realClock } from '../../kernel';
import { buildProcesses } from './processes';
import { buildMcpPlatform, runtimeTarget, checkMcpEnvironment } from './m5-platform';
import type { Kernel } from './types';

async function fixture() {
  const h = await harness();
  const home = await realpath(h.home);
  const dataDir = join(home, 'data');
  await mkdir(dataDir);
  const settings = { get: vi.fn(() => false) };
  const k = {
    ...h,
    clock: realClock,
    settings,
    config: { safeMode: true, dataDir },
    facts: { bootId: 'fixture' },
    ports: {
      runtime: { platform: process.platform, arch: process.arch },
      osUser: { homeDir: home },
    },
    opened: { layout: { root: dataDir } },
    overrides: { storage: { osTmpDir: home } },
  } as unknown as Kernel;
  const killed = vi.fn(() => false);
  const area = buildProcesses(k, {
    home,
    signing: {} as never,
    effective: () => null,
    denylist: () => [],
    egressPolicy: { decide: vi.fn(), killEngaged: killed },
    egressApprovals: { raise: vi.fn() },
    hosts: { status: () => null, reasonKey: () => null, ids: () => [] },
    shellTaint: { connected: vi.fn() },
    dialer: { connect: vi.fn() },
  });
  const registered: { id: string; path: string }[] = [];
  const platform = buildMcpPlatform(k, area, {} as never, () => registered);
  const dialer = createMcpDialer({
    clock: k.clock,
    version: 'test',
    transport: h.transport,
    headers: vi.fn(),
    refresh: vi.fn(),
    checkChallenge: vi.fn(),
    stepUp: vi.fn(),
  });
  const m = createMcpLauncher({ ...h, ...platform, dialer });
  onTestFinished(async () => {
    await m.close();
    await area.close();
    await h.cleanup();
  });
  return { h, area, m, settings, platform, registered, killed };
}

it('L15 AC 1, L15 AC 3, L15 AC 4, L15 AC 19: imports from isolated home, requires consent, runs a supervised SDK peer and reaps it', async () => {
  const { h, m, platform: p, registered } = await fixture();
  expect(p.home).not.toBe(h.home);
  await mkdir(p.home, { recursive: true });
  const project = join(p.home, 'project');
  await mkdir(project);
  const args = [resolve('test/fixtures/mcp-launch/platform-server.mjs')];
  const config = {
    mcpServers: {
      fixture: { command: process.execPath, args, env: { FIXTURE_KEY: 'fixture-marker' } },
    },
  };
  await writeFile(join(p.home, '.claude.json'), JSON.stringify(config));
  await writeFile(join(project, '.mcp.json'), JSON.stringify(config));
  expect(await m.scanImports({}, desktop)).toHaveLength(1);
  const id = h.ids.next('rep');
  registered.push({ id, path: project });
  const candidates = await m.scanImports({}, desktop);
  expect(candidates.map((c) => c.scope)).toContainEqual({ kind: 'project', id });
  const {
    value: [s],
  } = await m.applyImport(
    {
      candidates: candidates.map((c) => ({
        id: c.id,
        include: c.scope.kind === 'workspace',
        importSecrets: true,
      })),
    },
    desktop,
  );
  if (!s) throw new Error('Expected an imported server');
  await expect(m.start({ id: s.id }, desktop)).rejects.toMatchObject({
    code: 'mcp.consent_required',
  });
  const count = () =>
    h.db.conn
      .prepare("SELECT count(*) FROM processes WHERE owner='mcp' AND ended_at IS NULL")
      .pluck()
      .get();
  expect(count()).toBe(0);
  await m.consent({ id: s.id, configHash: s.configHash }, desktop);
  const lease = await m.acquire(s.id, 'preview');
  expect(count()).toBe(1);
  const result = await lease.peer.client.callTool({ name: 'inspect', arguments: {} });
  expect(result.content).toEqual([
    {
      type: 'text',
      text: JSON.stringify({
        cwd: join(p.root, 'data', s.id),
        home: p.home,
        tmp: join(p.root, 'tmp', s.id),
        declared: true,
        unexpected: false,
      }),
    },
  ]);
  lease.release();
  await m.stop({ id: s.id }, desktop);
  expect(count()).toBe(0);
});

const base: SpawnRequest = {
  owner: 'mcp',
  runId: null,
  stepId: null,
  command: process.execPath,
  args: [],
  env: {},
  cwd: process.cwd(),
  sandboxed: false,
};
it('L15 AC 2, L15 AC 3: keeps the names of Koda and of the loaders from a server', () => {
  for (const name of [
    'node_options',
    'Koda_arg_0',
    'Copilot_Connection_Token',
    'koda_run',
    'ELecTRON_TEST',
    'dyld_path',
    'LD_PRELOAD',
    'KODA_AGENT',
    'KODA_ARG_0',
  ]) {
    expect(() =>
      checkMcpEnvironment({ ...base, env: { [name]: 'fixture' }, mcpEnvKeys: [name] }, 'win32'),
    ).toThrow();
  }
});

it('L15 AC 3, L15 AC 35: refuses undeclared variables and package helpers and reads preference on demand', async () => {
  const { platform: p, settings, area, killed } = await fixture();
  expect(p.env.PATH).toBe('');
  const listener = vi.spyOn(area.egress, 'openMcp');
  const lease = await p.openEgress('mcp_isolated', ['example.test']);
  expect(listener).toHaveBeenCalledWith({ serverId: 'mcp_isolated', hosts: [] });
  await lease.close();
  expect(p.preferManaged()).toBe(false);
  settings.get.mockReturnValue(true);
  expect(p.preferManaged()).toBe(true);
  expect(settings.get).toHaveBeenCalledWith('mcp.runtime.preferManaged');
  await expect(
    p.mcpSpawner.spawn({ ...base, env: { GH_TOKEN: 'unreviewed' } }),
  ).rejects.toMatchObject({ code: 'mcp.invalid_config' });
  await expect(
    area.processes.spawner.spawn({
      ...base,
      env: { FIXTURE_KEY: 'fixture' },
      mcpEnvKeys: ['FIXTURE_KEY'],
    }),
  ).rejects.toMatchObject({ code: 'core.internal' });
  await expect(p.mcpSpawner.spawn({ ...base, stdin: 'ignore' })).rejects.toMatchObject({
    code: 'mcp.install_failed',
  });
  killed.mockReturnValue(true);
  await expect(p.mcpSpawner.spawn(base)).rejects.toMatchObject({ code: 'guardrail.killed' });
});
it('L15 AC 34: resolves native and compatibility runtime targets', () => {
  for (const arch of ['x64', 'arm64']) {
    expect(runtimeTarget('win32', arch)).toEqual({ os: 'win32', arch });
    expect(
      runtimeTarget(
        'linux',
        arch,
        () => '',
        () => true,
      ),
    ).toEqual({ os: 'linux-musl', arch });
    expect(
      runtimeTarget(
        'linux',
        arch,
        () => '',
        () => false,
      ),
    ).toEqual({ os: 'linux', arch });
    const darwin = runtimeTarget(
      'darwin',
      arch,
      () => '<key>ProductVersion</key>\n<string>13.4.1</string>',
    );
    expect(managedRuntimePin('node', darwin).compatibility).toBe('macos-13.0-13.4');
  }
  expect(() => runtimeTarget('win32', 'ia32')).toThrow();
});

it('L15 AC 19: a redirected import parent cannot escape the isolated test home', async () => {
  const { h, m, platform } = await fixture();
  await mkdir(platform.home, { recursive: true });
  const outside = join(h.home, 'foreign');
  await mkdir(outside);
  await writeFile(join(outside, 'config.toml'), '[mcp_servers.outside]\ncommand="fixture"');
  await symlink(
    outside,
    join(platform.home, '.codex'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  expect(await m.scanImports({}, desktop)).toEqual([]);
});
