import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { vi } from 'vitest';
import type { createCoveredSigning } from '../../../src/core/api/compose/covered';
import { createInbox } from '../../../src/core/inbox';
import { createMcpDialer, createMcpLauncher, type McpLauncher } from '../../../src/core/mcp';
import { createRequests } from '../../../src/core/mcp/protocol/requests';
import { createDiscovery } from '../../../src/core/mcp/tools/discovery';
import { createReviews } from '../../../src/core/mcp/tools/review';
import { liveCoveredEntries } from '../../../src/core/secrets';
import { harness } from './harness';

export const marker = 's8-synthetic-marker';
export async function writeS8Import(home: string) {
  await mkdir(home, { recursive: true });
  const sample = {
    command: process.execPath,
    args: [await realpath(resolve('test/fixtures/mcp-launch/s8-server.mjs'))],
    env: { FIXTURE_KEY: marker },
  };
  await writeFile(join(home, '.claude.json'), JSON.stringify({ mcpServers: { sample } }));
}

export async function s8Fixture(sign: typeof createCoveredSigning) {
  const h = await harness();
  const home = await realpath(h.home);
  const { coveredRows: registry, vault, rowMac } = h.vault;
  for (const entry of liveCoveredEntries(process.platform)) registry.register(entry);
  await rowMac.start();
  await rowMac.unlockLoad();
  const signing = sign({ db: h.db, registry, vault });
  const inbox = createInbox({ ...h, bus: h.domainBus });
  const reviews = createReviews({ ...h, signing, inbox, policy: () => null });
  const discovery = createDiscovery({
    ...h,
    reviews,
    launcher: (): McpLauncher => m,
    request: createRequests(h.clock, { elicit: vi.fn(), authorize: vi.fn() }).request,
  });
  const dialer = createMcpDialer({
    ...h,
    version: 'test',
    headers: vi.fn(),
    refresh: vi.fn(),
    checkChallenge: vi.fn(),
    stepUp: vi.fn(),
    changed: discovery.changed,
    closed: discovery.closed,
  });
  const m = createMcpLauncher({
    ...h,
    home,
    importRoot: home,
    dialer,
    env: { HOME: home, PATH: '', SystemRoot: process.env.SystemRoot },
    onReady: discovery.onReady,
    onInvalidate: discovery.onInvalidate,
  });
  return {
    m,
    home,
    discovery,
    signing,
    reviews,
    db: h.db,
    logs: h.logs,
    async close() {
      discovery.close();
      await m.close();
      await h.cleanup();
    },
  };
}
