import { realpath } from 'node:fs/promises';
import { expect, type ElectronApplication } from '@playwright/test';
import type { KodaClient } from '@koda/contracts/rpc';
import { rpc } from './launch';

interface Peer {
  name: string;
  script: string;
  args?: string[];
  origins?: string[];
  tools: string[];
}

export async function enablePeer(app: ElectronApplication, cwd: string, peer: Peer) {
  const {
    value: { id, configHash },
  } = await rpc<Awaited<ReturnType<KodaClient['mcp']['createServer']>>>(app, 'mcp.createServer', {
    name: peer.name,
    transport: 'stdio',
    scope: { kind: 'workspace' },
    launch: { kind: 'binary', command: process.execPath },
    args: [await realpath('test/fixtures/mcp-launch/' + peer.script), ...(peer.args ?? [])],
    cwd,
    appOrigins: peer.origins,
  });
  await expect(rpc(app, 'mcp.previewTools', { id })).rejects.toThrow('mcp.consent_required');
  await rpc(app, 'mcp.consent', { id, configHash });
  const { value: preview } = await rpc<Awaited<ReturnType<KodaClient['mcp']['previewTools']>>>(
    app,
    'mcp.previewTools',
    { id },
  );
  expect(preview.tools.map((tool) => tool.exposedName)).toEqual(peer.tools);
  await rpc(app, 'mcp.setEnabled', { id, enabled: true, toolsHash: preview.toolsHash });
  return id;
}
