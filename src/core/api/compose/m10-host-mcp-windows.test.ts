import {
  appendFileSync,
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { makeSshKey, startFakeSsh, type FakeSsh } from '../../../../test/fake-ssh';
import { canBuild, windowsProgram } from '../../../../test/fake-windows/relay';
import { resourcesWithHelpers } from '../../../../test/fixtures/host-helpers';
import { NPM_INTEGRITY } from '../../../../test/fixtures/m10-host-mcp';
import { windowsInstallers } from '../../../../test/fixtures/m10-host-mcp-windows';
import { gone } from '../../../../test/fixtures/processes';
import {
  hasPowerShell,
  hasWine,
  ownName,
  windowsName,
  windowsSystem,
} from '../../hosts/posix/testing';
import { withHostAgent } from './m10-host-agent-fixture';
import { during } from './m10-host-cli-fixture';
import { installs, mcpOf, server, SLOW, started, ticking, uses } from './m10-host-mcp-fixture';

/** Stdio MCP servers on a Windows host without a Core (L15 §5.15).
 * Tier 1 is the helper of Koda in wine, tier 2 is PowerShell 7. */

const key = makeSshKey();
let system: Awaited<ReturnType<typeof windowsSystem>>;
let fake: FakeSsh;
let bin: string;

const start = withHostAgent(
  () => startFakeProviderServer([...defaultRoutes]),
  () => ({
    key,
    server: {
      ...{ host: fake.host, port: fake.port, hostKey: fake.hostKey, link: fake.link },
      ...{ home: windowsName(system.home), here: system.home },
    },
  }),
);
async function host(more: object = {}) {
  const s = await start({
    ...more,
    connections: {
      registries: true,
      transport: {
        checkOAuth: () => Promise.reject(new Error('no sign-in in this test')),
        send: () =>
          Promise.resolve(Response.json({ version: '1.2.0', dist: { integrity: NPM_INTEGRITY } })),
      },
    },
  });
  ticking(s);
  return s;
}
const own = (text: string) => (/^[Zz]:/.test(text) ? ownName(text) : text);
const node = () => windowsName(join(bin, 'node.exe'));

describe.each([
  { tier: 'winsup', there: hasWine && canBuild },
  { tier: 'powershell', there: hasPowerShell },
] as const)(
  'an MCP server on a Windows host with $tier',
  { timeout: 240_000 },
  ({ tier, there }) => {
    let relay: { close(): void } | undefined;
    /** The installers only run in PowerShell, and wine starts a program of this computer by a relay. */
    const second = there && tier === 'powershell';

    beforeAll(async () => {
      if (!there) return;
      system = await windowsSystem(tier);
      const { home, env, serve } = system;
      bin = join(home, '../bin');
      windowsInstallers(home);
      if (tier === 'winsup')
        relay = await windowsProgram(bin, 'node', ({ args, cwd }) => ({
          ...{ file: process.execPath, args: args.map(own), cwd: own(cwd) },
          env: { PATH: '/usr/bin:/bin', HOME: home },
        }));
      fake = await startFakeSsh({
        ...{ users: { ada: { keys: [key.publicKey] } }, home, env },
        ident: 'OpenSSH_for_Windows_9.5',
        forwarding: { streamLocal: false },
        handlers: [serve],
      });
    });
    afterEach(() => {
      if (!there) return;
      for (const name of ['mcp-log', 'install-log', 'docker-is', '.koda'])
        rmSync(join(system.home, name), { recursive: true, force: true });
    });
    afterAll(async () => {
      relay?.close();
      await fake?.close();
      await system?.close();
    });

    it.runIf(there)(
      'L15 AC 33: starts the script behind a shim of npm with its Node, and a changed one asks for a new review',
      async () => {
        const s = await host(
          tier === 'winsup' ? { resourcesDir: resourcesWithHelpers('win32-x64') } : {},
        );
        const tool = join(bin, 'studio.cmd');
        const script = join(bin, 'studio.mjs');
        writeFileSync(script, readFileSync(join(system.home, 'server.mjs')));
        writeFileSync(tool, '@ECHO off\r\n"%_prog%"  "%dp0%\\studio.mjs" %*\r\n');
        const {
          id,
          tool: name,
          summary,
        } = await server(
          s,
          { launch: { kind: 'binary', command: 'studio' }, args: ['two words', '"q" %PATH% & x'] },
          SLOW,
        );
        expect(summary.consentSummary?.files).toMatchObject([{ path: windowsName(script) }]);
        expect((await s.t.client.mcp.getServer({ id })).config).toMatchObject({
          launch: { command: node() },
          args: [windowsName(script), 'two words', '"q" %PATH% & x'],
        });
        expect(await uses(s, name, s.id, SLOW)).toMatchObject([{ status: 'done' }]);
        const [first] = started(s);
        expect(first).toMatchObject({
          args: ['two words', '"q" %PATH% & x'],
          cwd: join(mcpOf(s), 'data', id),
        });
        // The root of the run in the words of a host with drives.
        expect(await s.results()).toContain(`seen ${String(first?.pid)} file:///Z:/`);
        await s.t.client.mcp.stop({ id });
        await expect.poll(() => gone(first?.pid ?? 0), SLOW).toBe(true);
        appendFileSync(script, '\n// changed');
        expect(await uses(s, name, s.id, SLOW)).toMatchObject([
          { status: 'failed', error_code: 'mcp.consent_required' },
        ]);
      },
    );

    it.runIf(second)(
      'L15 §5.15: ends with the link, and its batch file never gets a line break',
      async () => {
        const s = await host();
        const { tool } = await server(
          s,
          {
            launch: { kind: 'binary', command: node() },
            args: [windowsName(join(system.home, 'server.mjs'))],
          },
          SLOW,
        );
        expect(await uses(s, tool, s.id, SLOW)).toMatchObject([{ status: 'done' }]);
        const pid = started(s).at(-1)?.pid ?? 0;
        s.fake.link.cut({ refuse: true });
        await expect.poll(() => gone(pid), SLOW).toBe(true);
        s.fake.link.restore();

        writeFileSync(join(bin, 'plain.cmd'), '@echo off\r\n');
        const draft = { launch: { kind: 'binary', command: 'plain.cmd' }, args: ['a\nb'] } as const;
        await expect(
          server(s, { ...draft, name: 'plain', args: [...draft.args] }, SLOW),
        ).rejects.toMatchObject({ code: 'mcp.invalid_config' });
      },
    );

    it.runIf(second)(
      'L15 AC 33: installs an npm and a Python package there from the reviewed lock',
      async () => {
        const s = await host();
        const npm = await server(
          s,
          { name: 'npm', launch: { kind: 'npm', name: 'example' } },
          SLOW,
        );
        expect(npm.summary.consentSummary).toMatchObject({ integrity: NPM_INTEGRITY });
        expect(await uses(s, npm.tool, s.id, SLOW)).toMatchObject([{ status: 'done' }]);
        const [first, ...more] = installs(s);
        // One installation, and this start uses it as it was reviewed.
        expect(more).toEqual([]);
        expect(first).toMatch(/^npm install .*--ignore-scripts.* HOME=Z:.*\\pkgs\\npm\\/);
        await s.t.client.mcp.stop({ id: npm.id });
        const all = join(mcpOf(s), 'pkgs/npm/example@1.2.0');
        const [folder = ''] = readdirSync(all);
        appendFileSync(join(all, folder, 'node_modules/example/index.mjs'), '// changed');
        expect(await uses(s, npm.tool, s.id, SLOW)).toMatchObject([{ status: 'done' }]);
        expect(installs(s)[1]).toContain('npm ci ');
        expect(readdirSync(all)).toHaveLength(1);
        expect(readdirSync(all)).not.toContain(folder);

        const pypi = { kind: 'pypi', name: 'example', version: '1.2.0' } as const;
        const wheel = await server(s, { name: 'wheel', launch: pypi }, SLOW);
        expect(await uses(s, wheel.tool, s.id, SLOW)).toMatchObject([{ status: 'done' }]);
        const steps = installs(s).filter((line) => line.startsWith('uv'));
        expect(steps).toHaveLength(3);
        expect(steps[2]).toContain('pip install --require-hashes --only-binary :all:');
        await during(s, s.t.client.mcp.removeServer({ id: wheel.id }), SLOW);
        await expect
          .poll(() => readdirSync(join(mcpOf(s), 'pkgs/pypi/example@1.2.0')), SLOW)
          .toEqual([]);
      },
    );

    it.runIf(second)(
      'L15 AC 33: starts a container of Linux by its digest, and refuses a Docker of Windows ones',
      async () => {
        const s = await host();
        const oci = { kind: 'oci', name: 'example', version: '1' } as const;
        writeFileSync(join(system.home, 'docker-is'), 'windows');
        await expect(server(s, { name: 'box', launch: oci }, SLOW)).rejects.toMatchObject({
          code: 'mcp.runtime_missing',
          data: { message: { params: { tool: 'docker', reason: 'windows_containers' } } },
        });
        expect(installs(s)).toEqual([]);
        rmSync(join(system.home, 'docker-is'));
        const box = await server(s, { name: 'box', launch: oci }, SLOW);
        expect(await uses(s, box.tool, s.id, SLOW)).toMatchObject([{ status: 'done' }]);
        const run = installs(s).findLast((line) => line.startsWith('docker run'));
        expect(run).toContain(`example@sha256:${'a'.repeat(64)}`);
        expect(run).toContain(
          `type=bind,src=${windowsName(join(mcpOf(s), 'data', box.id))},dst=/data`,
        );
      },
    );

    it.runIf(second)(
      'L15 §5.13: a server that asks for a sandbox is refused, and nothing starts',
      async () => {
        const s = await host();
        const draft = { launch: { kind: 'binary', command: 'node' }, sandbox: true } as const;
        await expect(server(s, draft, SLOW)).rejects.toMatchObject({
          code: 'mcp.sandbox_unavailable',
        });
        expect(existsSync(join(mcpOf(s), 'data'))).toBe(false);
      },
    );
  },
);
