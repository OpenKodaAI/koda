import Database from 'better-sqlite3';
import { realpath } from 'node:fs/promises';
import { expect, it, onTestFinished, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { sample } from '../../../../test/fixtures/timing';
import type { CoveredReader } from '../../secrets';
import { desktopFixture, type Desktop } from './m4-fixture';
import * as tools from './tools';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

async function enable(t: Desktop, name: string, count: 100 | 200) {
  const { mcp } = t.client;
  const {
    value: { id, configHash },
  } = await mcp.createServer({
    name,
    transport: 'stdio',
    scope: { kind: 'workspace' },
    launch: { kind: 'binary', command: process.execPath },
    args: [await realpath('test/fixtures/mcp-launch/s8-session.mjs'), String(count)],
    cwd: t.home,
  });
  await mcp.consent({ id, configHash });
  const { value: preview } = await mcp.previewTools({ id });
  expect(preview.tools).toHaveLength(count);
  await mcp.setEnabled({ id, enabled: true, toolsHash: preview.toolsHash });
  return id;
}

async function session() {
  const t = await desktop();
  const { conversationId } = await t.chat();
  const {
    asOf: { sessionId },
  } = await t.client.messages.list({ conversationId });
  const id = await enable(t, 'alpha', 200);
  await enable(t, 'beta', 200);
  await enable(t, 'gamma', 100);
  const signed = t.db
    .prepare(
      "SELECT count(*) FROM tool_definitions WHERE origin='mcp' AND mac IS NOT NULL AND mac <> 'unsigned'",
    )
    .pluck();
  expect(signed.get()).toBe(500);
  async function count() {
    const { deferred } = await t.client.tools.forSession({ sessionId });
    return deferred.find((bucket) => bucket.id === 'integrations')?.count ?? 0;
  }
  return {
    count,
    t,
    sessionId,
    id,
    signed,
    revoke: () => t.client.mcp.setEnabled({ id, enabled: false }),
    alphaCount: () =>
      t.db
        .prepare("SELECT count(*) FROM tool_definitions WHERE origin='mcp' AND origin_ref=?")
        .pluck()
        .get(id),
  };
}

const metric = it.runIf(process.env['KODA_MCP_SESSION_PERF'] === '1');
metric('L15 §8 measures tools.forSession across 500 signed, approved MCP tools', async () => {
  const { count, signed, revoke, alphaCount } = await session();
  const counts: number[] = [];
  const timing = await sample(30, async () => {
    counts.push(await count());
  });
  expect(counts).toEqual(Array(timing.n + 1).fill(500));
  expect(alphaCount()).toBe(200);
  await revoke();
  const remaining = await count();
  expect(remaining).toBe(300);
  expect(alphaCount()).toBe(0);
  expect(signed.get()).toBe(300);
  console.warn(
    'MCP session RPC',
    JSON.stringify({
      first: timing.cold,
      p50: timing.median,
      p95: timing.p95,
      n: timing.n,
      remaining,
    }),
  );
});

type Row = Parameters<CoveredReader['effective']>[1];
// A separate desktop keeps both the single-row and batch probes outside the timed path.
function observe(reader: CoveredReader) {
  const single = vi.spyOn(reader, 'effective');
  const batch = reader.effectiveMany && vi.spyOn(reader, 'effectiveMany');
  return {
    clear() {
      single.mockClear();
      batch?.mockClear();
    },
    summary() {
      const names = (table: string, rows: readonly Row[]) =>
        table === 'tool_definitions'
          ? rows.map((row) => String(row.name)).filter((name) => name.startsWith('mcp__'))
          : [];
      const singles = single.mock.calls.flatMap(([table, row]) => names(table, [row]));
      const batches = batch?.mock.calls.flatMap(([table, rows]) => names(table, rows)) ?? [];
      return {
        singleRows: singles.length,
        batchRows: batches.length,
        unique: new Set([...singles, ...batches]).size,
      };
    },
  };
}

function observeSessionReader(attach: (reader: CoveredReader) => void) {
  const { createTools } = tools;
  onTestFinished(() => {
    vi.restoreAllMocks();
  });
  vi.spyOn(tools, 'createTools').mockImplementation((kernel, deps) => {
    attach(deps.secrets.rowMac.reader);
    return createTools(kernel, deps);
  });
}

metric('L15 §8 counts real covered reads during a separate tools.forSession request', async () => {
  let probe: ReturnType<typeof observe> | undefined;
  observeSessionReader((reader) => {
    probe = observe(reader);
  });
  const { count } = await session();
  if (!probe) throw new Error('Missing desktop covered reader');
  probe.clear();
  expect(await count()).toBe(500);
  const reads = probe.summary();
  expect(reads).toEqual({ singleRows: 0, batchRows: 500, unique: 500 });
  console.warn('MCP session covered reads', JSON.stringify(reads));
});

it('L15 §8 never mixes a withdrawn server with a newly loaded tool in a session', async () => {
  let change: (() => void) | undefined;
  observeSessionReader((reader) => {
    const batch = reader.effectiveMany;
    if (!batch) throw new Error('Missing batch reader');
    vi.spyOn(reader, 'effectiveMany').mockImplementation((table, rows) => {
      if (table === 'tool_definitions') change?.();
      return batch(table, rows);
    });
  });
  const { count, t, sessionId, id } = await session();
  const chat = await t.chat('Other');
  const { asOf } = await t.client.messages.list({ conversationId: chat.conversationId });
  expect(await count()).toBe(500);
  const other = new Database(t.db.name);
  try {
    other.pragma('foreign_keys=ON');
    const load = other.prepare(
      'INSERT INTO session_tools (session_id,tool_name,loaded_at,last_used_at) VALUES (?,?,1,1)',
    );
    change = other.transaction(() => {
      change = undefined;
      other.prepare('UPDATE mcp_servers SET enabled=0 WHERE id=?').run(id);
      load.run(sessionId, 'mcp__beta__lookup_0');
    });
    // Both changes become visible on the next request. A mixed read reports 499.
    expect(await count()).toBe(500);
    expect(change).toBeUndefined();
    let writes = 0;
    change = () => {
      load.run(asOf.sessionId, 'mcp__beta__lookup_' + writes++);
    };
    expect(await count()).toBe(299);
    expect(await count()).toBe(299);
    expect(writes).toBe(2);
    change = undefined;
    const name = 'mcp__beta__lookup_1';
    await t.client.tools.setOverride({ name, enabled: false });
    expect(await count()).toBe(298);
    await t.client.tools.setOverride({ name, enabled: true });
    expect(await count()).toBe(299);
  } finally {
    other.close();
  }
});
