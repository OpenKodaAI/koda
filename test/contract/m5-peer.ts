import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { expect } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { first, refusal, stagedResource } from './m5-servers';
import { ROOT } from './real-core';
import type { ContractBackend } from './transport';

type Mcp = KodaClient['mcp'];

async function importPeer(mcp: Mcp, dataDir: string, cwd: string) {
  // In a test build the launcher isolates imports below the scenario's TMPDIR, independently of HOME.
  const data = realpathSync.native(dataDir);
  const profile = createHash('sha256').update(data).digest('hex');
  const root = join(dirname(data), 'temp', 'koda-mcp', profile, 'test-home');
  await mkdir(root, { recursive: true });
  const file = join(root, '.claude.json');
  const script = join(ROOT, 'test/fixtures/mcp-launch/contract-peer.mjs');
  const reports = { command: process.execPath, args: [script], cwd };
  const source = JSON.stringify({ mcpServers: { reports } });
  await writeFile(file, source, { flag: 'wx' });
  const scan = await mcp.scanImports({});
  expect(scan).toMatchObject([{ name: 'reports', source: 'claude-user', flags: [] }]);
  const [candidate] = scan;
  if (!candidate) throw new Error('Expected an import candidate');
  const { value } = await mcp.applyImport({
    candidates: [{ id: candidate.id, include: true, importSecrets: false }],
  });
  expect(value).toMatchObject([{ origin: 'import', enabled: false, attention: 'consent' }]);
  expect(await readFile(file)).toEqual(Buffer.from(source));
  const [server] = value;
  if (!server) throw new Error('Expected the imported server');
  return server;
}

async function readContent(mcp: Mcp, serverId: string) {
  const uri = 'fixture://reports/weekly';
  const mimeType = 'text/plain';
  expect(await mcp.listResources({ serverId })).toEqual({
    items: [{ name: 'weekly', uri, mimeType }],
    nextCursor: null,
  });
  expect((await mcp.readResource({ serverId, uri })).value).toEqual({
    mimeType,
    text: 'Weekly report',
  });
  const name = 'summarize';
  expect(await mcp.listPrompts({ serverId })).toEqual([
    { name, title: 'Summarize', arguments: [{ name: 'topic', required: true }] },
  ]);
  const prompt = await mcp.getPrompt({ serverId, name, args: { topic: 'shipments' } });
  expect(prompt.value.messages).toEqual([
    { role: 'user', content: { type: 'text', text: 'Summarize shipments' } },
  ]);
}

async function restartAndReview(mcp: Mcp, id: string, cwd: string) {
  const serverId = id;
  const before = await mcp.listTools({ serverId });
  expect(before.tools).toMatchObject([{ name: 'inspect', state: 'approved' }]);
  // Only a fresh process reads this marker. Returning the existing running peer would miss the new tool.
  await writeFile(join(cwd, 'expanded'), '', { flag: 'wx' });
  expect((await mcp.restart({ id })).value.status).toBe('running');
  const next = await mcp.listTools({ serverId });
  expect(next.tools).toMatchObject([
    { name: 'inspect', state: 'approved' },
    { name: 'outline', state: 'pending' },
  ]);
  const approve = (toolsHash: string) =>
    mcp.reviewTools({ serverId, toolsHash, approve: ['outline'], reject: [] });
  await refusal(approve(before.toolsHash), 'mcp.hash_stale');
  expect((await approve(next.toolsHash)).value.tools).toMatchObject([
    { name: 'inspect', state: 'approved' },
    { name: 'outline', state: 'approved' },
  ]);
  const changed = await mcp.setToolEnabled({ serverId, name: 'inspect', enabled: false });
  expect(changed.value).toMatchObject({ name: 'inspect', enabled: false });
  expect((await mcp.getServer({ id })).tools).toEqual(['outline']);
}

export async function realPeer(backend: ContractBackend) {
  const {
    client: { mcp },
    home,
    dataDir,
  } = backend;
  if (!home || !dataDir) throw new Error('Expected an isolated headless Core');
  const cwd = realpathSync.native(home);
  const { id, configHash } = await importPeer(mcp, dataDir, cwd);
  await refusal(mcp.previewTools({ id }), 'mcp.consent_required');
  await mcp.consent({ id, configHash });
  const { value: preview } = await mcp.previewTools({ id });
  expect(preview.tools).toMatchObject([{ name: 'inspect' }]);
  const enabled = await mcp.setEnabled({ id, enabled: true, toolsHash: preview.toolsHash });
  expect(enabled.value.tools).toEqual(['inspect']);
  expect((await mcp.stop({ id })).value.status).toBe('stopped');
  expect(await first(mcp.logs({ serverId: id, after: 0 }))).toMatchObject({
    type: 'items',
    items: expect.arrayContaining([
      expect.objectContaining({ source: 'stderr', text: 'Contract peer ready' }),
    ]),
  });
  expect((await mcp.start({ id })).value.status).toBe('running');
  await restartAndReview(mcp, id, cwd);
  await readContent(mcp, id);
  await stagedResource(backend, id, 'fixture://reports/weekly', 'Weekly report');
  await mcp.removeServer({ id });
}
