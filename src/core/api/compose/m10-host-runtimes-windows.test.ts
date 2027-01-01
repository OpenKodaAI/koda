import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import {
  startConnectProxy,
  startTlsUpstream,
  TEST_TLS,
} from '../../../../test/fake-provider-http/tunnel';
import { makeSshKey, startFakeSsh, type FakeSsh } from '../../../../test/fake-ssh';
import { NPM_INTEGRITY } from '../../../../test/fixtures/m10-host-mcp';
import { hasPowerShell, windowsName, windowsSystem } from '../../hosts/posix/testing';
import { withHostAgent } from './m10-host-agent-fixture';
import { offeredRuntimes } from './m10-host-runtimes';
import { server, SLOW, ticking, uses, type There } from './m10-host-mcp-fixture';

/** Node and uv that Koda brings to a Windows host for its MCP servers (L24b §5.34), with PowerShell 7. */

const vendor = await vi.hoisted(async () => {
  const { windowsVendor } = await import('../../../../test/fixtures/runtime-windows');
  return windowsVendor();
});
vi.mock('../../../../resources/managed-runtimes.json', () => ({ default: vendor.pins }));

const key = makeSshKey();
let system: Awaited<ReturnType<typeof windowsSystem>>;
let fake: FakeSsh;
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
const kept = () => {
  const folder = join(system.home, '.koda/runtime');
  return existsSync(folder) ? readdirSync(folder).sort() : [];
};
async function brings(s: There, kind: 'node' | 'uv') {
  const { hosts } = s.t.client;
  const { jobId } = (await hosts.installRuntime({ id: s.id, kind })).value;
  let last: object | undefined;
  for await (const frame of await hosts.job({ jobId })) {
    if (frame.type === 'items') last = frame.items.at(-1);
    if (frame.type === 'end') break;
  }
  expect(last).toMatchObject({ done: true, pct: 100 });
  expect(last).not.toHaveProperty('error');
}

it('L24b §5.34: a Windows host is offered the ones of its processor', () => {
  const of = (arch: string) =>
    offeredRuntimes({ capabilities: { os: 'Windows', platform: 'windows', arch } as never });
  expect(of('AMD64').map(({ kind }) => kind)).toEqual(['node', 'uv']);
  expect(of('ARM64').map(({ url }) => url)).toEqual(
    vendor.pins.filter(({ arch }) => arch === 'arm64').map(({ url }) => url),
  );
  expect(of('x86')).toEqual([]);
});

describe.runIf(hasPowerShell)('a Windows host without Node and uv', { timeout: 240_000 }, () => {
  const ends: (() => unknown)[] = [];
  beforeAll(async () => {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'koda-ca-')));
    writeFileSync(join(folder, 'ca.pem'), TEST_TLS.cert);
    const upstream = await startTlsUpstream(vendor.serve);
    const proxy = await startConnectProxy('tunnel', upstream.port);
    system = await windowsSystem('powershell', {
      ...{ HTTPS_PROXY: proxy.url, SSL_CERT_FILE: join(folder, 'ca.pem'), NO_PROXY: '' },
    });
    const { home, env, serve } = system;
    fake = await startFakeSsh({
      ...{ users: { ada: { keys: [key.publicKey] } }, home, env },
      ident: 'OpenSSH_for_Windows_9.5',
      forwarding: { streamLocal: false },
      handlers: [serve],
    });
    ends.push(
      () => fake.close(),
      () => system.close(),
      () => proxy.close(),
      () => upstream.close(),
      () => rmSync(folder, { recursive: true }),
    );
  });
  afterAll(async () => {
    for (const end of ends) await end();
    vendor.close();
  });

  it('L24b AC 56: an npm and a Python server get the managed Node and uv after a yes', async () => {
    const s = await start({
      connections: {
        registries: true,
        transport: {
          checkOAuth: () => Promise.reject(new Error('no sign-in in this test')),
          send: () =>
            Promise.resolve(
              Response.json({ version: '1.2.0', dist: { integrity: NPM_INTEGRITY } }),
            ),
        },
      },
    });
    ticking(s);
    const npm = { name: 'npm', launch: { kind: 'npm', name: 'example' } } as const;
    await expect(server(s, npm, SLOW)).rejects.toMatchObject({
      code: 'mcp.runtime_missing',
      data: { message: { params: { tool: 'node' } } },
    });
    expect(kept()).toEqual([]);
    expect((await s.t.client.hosts.get({ id: s.id })).offeredRuntimes).toMatchObject([
      { kind: 'node', version: '26.15.0', url: vendor.pins[0]?.url },
      { kind: 'uv', version: '0.13.16' },
    ]);

    await brings(s, 'node');
    expect(kept()).toEqual(['node-26.15.0']);
    const first = await server(s, npm, SLOW);
    expect(await uses(s, first.tool, s.id, SLOW)).toMatchObject([{ status: 'done' }]);

    await brings(s, 'uv');
    const pypi = { kind: 'pypi', name: 'example', version: '1.2.0' } as const;
    const second = await server(s, { name: 'wheel', launch: pypi }, SLOW);
    expect(await uses(s, second.tool, s.id, SLOW)).toMatchObject([{ status: 'done' }]);

    const [node = '', ...uv] = vendor.installs();
    expect(node).toContain('--ignore-scripts');
    expect(node).toContain('/.koda/runtime/node-26.15.0/node.exe');
    expect(uv).toHaveLength(3);
    for (const step of uv) expect(step).toContain('/.koda/runtime/uv-0.13.16/uv.exe');
    const [namespace = ''] = readdirSync(join(system.home, '.koda/n'));
    const claim = readFileSync(join(system.home, '.koda/n', namespace, 'runtimes'), 'utf8');
    expect(claim.split('\n').sort()).toEqual(['', 'node-26.15.0', 'uv-0.13.16']);
  });
});
