import { join, resolve } from 'node:path';
import { writeFile, readFile } from 'node:fs/promises';
import { vi } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import type { McpEndpoint, McpPeer } from '../../../src/core/mcp/ports';
import { createMcpLauncher } from '../../../src/core/mcp/launch';
import { desktop } from './testing';
import { launchVault } from './vault-testing';

export async function harness() {
  const t = await launchVault();
  const peers: McpEndpoint[] = [];
  const connect = vi.fn(async (_policy: unknown, e: McpEndpoint) => {
    peers.push(e);
    const client = new Client({ name: 'fixture', version: '1.0' });
    vi.spyOn(client, 'listTools').mockResolvedValue({
      tools: [{ name: 'echo', inputSchema: { type: 'object' } }],
    });
    vi.spyOn(client, 'ping').mockResolvedValue({});
    return {
      client,
      protocolVersion: '2025-11-25',
      close: async () => {
        if (e.transport === 'stdio') e.child.stdin?.end();
      },
    };
  });
  const d = {
    ...t,
    env: {
      ...t.env,
      AWS_SECRET_ACCESS_KEY: 'synthetic-test-placeholder',
      NODE_OPTIONS: 'unsafe-test-value',
    },
    random: () => 0.5,
    locks: { put: vi.fn(), get: vi.fn(), retain: vi.fn(), drop: vi.fn() },
    transport: { send: vi.fn() },
    target: { os: 'linux' as const, arch: 'x64' as const },
    preferManaged: () => false,
    sandbox: { status: () => 'unavailable' as const, reason: () => 'userns_restricted' as const },
    openEgress: vi.fn(),
    authorization: { headers: vi.fn(), revoke: vi.fn() },
    dialer: { connect },
    listDraftTools: vi.fn(async (_peer: McpPeer, _signal: AbortSignal) => [
      { name: 'echo', description: '' },
    ]),
    onReady: vi.fn(async () => {}),
    onInvalidate: vi.fn(),
    projects: () => [],
  };
  const m = createMcpLauncher(d);
  const script = join(t.home, 'server.cjs');
  await writeFile(script, await readFile(resolve('test/fixtures/mcp-launch/server.cjs')));
  const draft = {
    name: 'demo',
    transport: 'stdio' as const,
    scope: { kind: 'workspace' as const },
    launch: { kind: 'binary' as const, command: process.execPath },
    args: [script, 'a&b', '%PATH%', ''],
    idleStopMs: 60000,
  };
  async function setup() {
    const { value } = await m.createServer(draft, desktop);
    const { id, configHash } = value;
    await m.consent({ id, configHash }, desktop);
    return id;
  }
  function enabled(id: string) {
    t.db.conn.prepare('UPDATE mcp_servers SET enabled=1 WHERE id=?').run(id);
  }
  return {
    ...d,
    peers,
    m,
    draft,
    script,
    setup,
    enabled,
    connect,
    async cleanup() {
      await m.close();
      t.close();
    },
  };
}
