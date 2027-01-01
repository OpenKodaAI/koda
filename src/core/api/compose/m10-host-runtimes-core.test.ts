import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { McpServerDraft } from '@koda/contracts/entities/mcp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { NPM_INTEGRITY } from '../../../../test/fixtures/m10-host-mcp';
import { hostWithoutRuntimes } from '../../../../test/fixtures/runtime-vendor';
import { mirrorPair, said } from './m10-mirror-fixture';
import { onHost, person, uses, vendors } from './m10-mirror-mcp-fixture';

/** The servers of npm and PyPI on a host that has a Core of its own but no Node (L24b §5.34). */

const vendor = await vi.hoisted(async () => {
  const { runtimeVendor } = await import('../../../../test/fixtures/runtime-vendor');
  return runtimeVendor();
});
vi.mock('../../../../resources/managed-runtimes.json', () => ({ default: vendor.pins }));

const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
let there: ReturnType<typeof hostWithoutRuntimes>;
beforeEach(() => {
  there = hostWithoutRuntimes(vendor, { sandbox: true });
  vendors(() => Response.json({ version: '1.2.0', dist: { integrity: NPM_INTEGRITY } }), {
    ...{ registries: true, installers: true },
  });
});
afterEach(() => {
  there.close();
  vendor.forget();
});

async function host() {
  const h = await pair({ full: true, server: { env: { PATH: there.PATH } }, before: there.login });
  const kept = () => {
    const folder = join(h.p.home, '.koda/runtime');
    return existsSync(folder) ? readdirSync(folder).sort() : [];
  };
  async function bring(kind: 'node' | 'uv') {
    const { hosts } = h.t.client;
    const { jobId } = (await hosts.installRuntime({ id: h.p.id, kind })).value;
    for await (const frame of await hosts.job({ jobId }))
      if (frame.type === 'end' || (frame.type === 'items' && frame.items.at(-1)?.done)) break;
  }
  const { approve } = person(h);
  const server = (launch: NonNullable<McpServerDraft['launch']>) =>
    approve({ name: launch.kind, transport: 'stdio', hostId: h.p.id, launch });
  /** A run on the host that calls the tool of the server. */
  async function calls(tool: string) {
    await h.load([uses(tool), said('Seen')]);
    const { runId } = await h.send(await h.talk(), 'Look');
    await h.until(() => h.run(runId!)).toMatchObject({ status: 'completed' });
    return onHost(h).callsOf(runId!);
  }
  return { h, kept, bring, server, calls };
}

const TIME = { timeout: 60_000 };
describe.skipIf(process.platform === 'win32')('a host with a Core and without Node', TIME, () => {
  it('L24b AC 56: its Core runs an npm server with the Node that the desktop brought', async () => {
    const { h, bring, server, calls, kept } = await host();
    await bring('node');
    const { tool } = await server({ kind: 'npm', name: 'example' });
    const reviewed = vendor.installs().length;
    expect(await calls(tool)).toMatchObject([{ tool_name: tool, status: 'done' }]);

    // It installs what the person reviewed, from the lock, in a folder of its own.
    const [own = '', ...more] = vendor.installs().slice(reviewed);
    expect(more).toEqual([]);
    expect(own).toMatch(/^npm ci /);
    expect(own).toContain(`BY=${h.p.home}/.koda/runtime/node-26.15.0/bin/node`);
    expect(own).not.toContain(`${h.p.space}/mcp/`);

    // A later Koda pins a later version. The run brings it, and nobody asks again.
    rmSync(join(h.p.home, '.koda/runtime'), { recursive: true });
    h.t.db
      .prepare('update hosts set managed_runtimes = ? where id = ?')
      .run(JSON.stringify({ node: { version: '26.1.0', consentedAt: 5 } }), h.p.id);
    h.p.kill();
    await h.until(() => h.p.link().state).not.toBe('linked');
    await h.until(() => h.p.link().state).toBe('linked');
    expect(await calls(tool)).toMatchObject([{ status: 'done' }]);
    expect(kept()).toEqual(['node-26.15.0']);
    expect(vendor.installs().at(-1)).toMatch(/^npm ci .*node-26\.15\.0/);
  });

  it('L24b AC 56: and one of PyPI with the uv, which it has only after a yes', async () => {
    const { h, bring, server, calls, kept } = await host();
    const pypi = { kind: 'pypi', name: 'example', version: '1.2.0' } as const;
    await expect(server(pypi)).rejects.toMatchObject({ code: 'mcp.runtime_missing' });
    await bring('uv');
    const { tool } = await server(pypi);
    expect(await calls(tool)).toMatchObject([{ status: 'done' }]);
    expect(vendor.installs().at(-1)).toContain(`BY=${h.p.home}/.koda/runtime/uv-0.13.16/uv`);

    // Without the yes nothing is brought, and the model reads why the tool does not work.
    rmSync(join(h.p.home, '.koda/runtime'), { recursive: true });
    h.t.db.prepare("update hosts set managed_runtimes = '{}' where id = ?").run(h.p.id);
    h.p.kill();
    await h.until(() => h.p.link().state).not.toBe('linked');
    await h.until(() => h.p.link().state).toBe('linked');
    expect(await calls(tool)).toMatchObject([
      { status: 'failed', error_code: 'mcp.runtime_missing' },
    ]);
    expect(kept()).toEqual([]);
  });
});
