import { it, expect, describe, vi, afterEach, beforeEach } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { createEventStore } from '../../db';
import { createInbox } from '../../inbox';
import { createInventory } from './inventory';
import * as records from './records';
import { createReviews } from './review';
import type { IndexSigning } from './projection';
import { KodaError } from '../../kernel';

let t: MigratedTestDb;
let id: string;
let manager: ReturnType<typeof createReviews>;
let inventory: ReturnType<typeof createInventory>;
let mutations: (() => void) | undefined;
const tool = {
  name: 'find',
  title: 'Lookup',
  description: 'First',
  inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
  annotations: { readOnlyHint: true },
};
const replacement = { ...tool, description: 'Second' };
const toggle = (next: boolean) =>
  t.db.conn.prepare('UPDATE mcp_servers SET auto_accept_tool_changes=?').run(Number(next));
const config = 'a'.repeat(64);
function observe(tools: unknown[], preview = false) {
  return manager.observe(id, config, tools, preview);
}
async function start() {
  const first = await observe([tool], true);
  await manager.enable(id, true, first.toolsHash, 'local-desktop');
}
function count(from: string) {
  return t.db.conn
    .prepare('SELECT count(*) FROM ' + from)
    .pluck()
    .get();
}
function verifySigning(): IndexSigning {
  return {
    unlocked: () => true,
    async write(changes, fn) {
      mutations?.();
      return t.db.write((tx) => fn(tx, changes));
    },
    signStored(tx, table, name) {
      expect(table).toBe('tool_definitions');
      tx.conn.prepare("UPDATE tool_definitions SET mac='signed' WHERE name=?").run(name);
      return 'signed';
    },
    apply: vi.fn(),
    async remove(keys, by, fn) {
      return t.db.write(fn);
    },
  };
}
beforeEach(() => {
  t = migratedTestDb();
  id = t.ids.next('mcp');
  t.db.conn
    .prepare(
      `INSERT INTO mcp_servers(id,name,transport,url,config_hash,consented_hash,created_at,updated_at)
 VALUES(?,'demo','http','https://mcp.test',?,?,0,0)`,
    )
    .run(id, config, config);
  mutations = undefined;
  const inbox = createInbox({ ...t, bus: { emit: vi.fn() } });
  const deps = {
    ...t,
    events: createEventStore(t),
    inbox,
    signing: verifySigning(),
    policy: () => null,
    nativeIndex: (integrationId: string) => {
      const name = integrationId + '__api__find';
      return new Map([
        [
          name,
          {
            timeout: 15000,
            row: { name, tool, hash: 'e'.repeat(64), risk: ['read' as const], tokenEstimate: 40 },
          },
        ],
      ]);
    },
  };
  inventory = createInventory(deps);
  manager = createReviews(deps, (...args) => inventory.remember(...args));
});
afterEach(() => t.close());
describe('MCP definition reconciliation', () => {
  it('reports the sorted exposure limit without warning for an exact match', async () => {
    const over = Array.from({ length: 201 }, (_, index) => ({
      ...tool,
      name: 'op_' + String(200 - index).padStart(3, '0'),
    }));
    const preview = await observe(over, true);
    expect(preview).toMatchObject({ warning: { key: 'mcp.tool_limit' } });
    expect(preview.tools.map(({ name }) => name)).toEqual(
      over
        .slice(1)
        .reverse()
        .map(({ name }) => name),
    );
    expect(await observe(over.slice(1), true)).not.toHaveProperty('warning');
  });
  it('rolls back activation and approvals when another origin owns a projected name', async () => {
    const preview = await observe([tool], true);
    await manager.enable(id, true, preview.toolsHash, 'local-desktop');
    t.db.conn.prepare("UPDATE tool_definitions SET origin_ref='elsewhere'").run();
    t.db.conn.prepare('UPDATE mcp_servers SET enabled = 0').run();
    const changed = await observe([replacement], true);
    await expect(
      manager.enable(id, true, changed.toolsHash, 'local-desktop'),
    ).rejects.toMatchObject({ code: 'tool.name_conflict' });
    expect(manager.list(id)).toEqual(changed);
    expect(count('mcp_servers WHERE enabled=1')).toBe(0);
    expect(count("tool_definitions WHERE origin_ref='elsewhere' AND description='First'")).toBe(1);
  });
  it('L15 AC 5: withdraws a changed definition from both indexes, keeps a diff and emits once', async () => {
    await start();
    expect(count("tool_definitions WHERE mac='signed' AND taints=1")).toBe(1);
    expect(count("tool_definitions_fts WHERE tool_definitions_fts MATCH 'First'")).toBe(1);
    const result = await observe([replacement]);
    expect(result.tools[0]).toMatchObject({
      state: 'changed',
      changedFields: ['description'],
      previous: { description: 'First' },
    });
    expect(count('tool_definitions')).toBe(0);
    expect(count('tool_definitions_fts')).toBe(0);
    await observe([replacement]);
    expect(count("events WHERE name='mcp.tools_changed'")).toBe(1);
    expect(count("inbox_items WHERE kind='review'")).toBe(1);
    const approved = await manager.review(
      { serverId: id, toolsHash: result.toolsHash, approve: ['find'], reject: [] },
      'local-desktop',
    );
    expect(approved.tools[0]?.state).toBe('approved');
    expect(count("tool_definitions_fts WHERE tool_definitions_fts MATCH 'Second'")).toBe(1);
    expect(count('inbox_items WHERE read_at IS NULL')).toBe(0);
  });
  it('L15 AC 22: approves only the exact preview and refuses stale, mixed or conflicting reviews', async () => {
    const preview = await observe([tool], true);
    const changed = await observe([tool, { ...tool, name: 'extra' }], true);
    await expect(
      manager.enable(id, true, preview.toolsHash, 'local-desktop'),
    ).rejects.toMatchObject({ code: 'mcp.hash_stale' });
    expect(count('tool_definitions')).toBe(0);
    await manager.enable(id, true, changed.toolsHash, 'local-desktop');
    const latest = await observe([tool, { ...tool, name: 'third' }]);
    expect(latest.tools.find((r) => r.name === 'third')?.state).toBe('pending');
    for (const reject of [['third'], ['missing']]) {
      await expect(
        manager.review(
          { serverId: id, toolsHash: latest.toolsHash, approve: ['third'], reject },
          'local-desktop',
        ),
      ).rejects.toMatchObject({ code: 'mcp.hash_stale' });
    }
    expect(count('tool_definitions')).toBe(1);
  });
  it('L15 AC 23: logs unchanged-class upgrades, retains manual raises and never auto-accepts more power', async () => {
    toggle(true);
    await start();
    const viewed = manager.list(id);
    await manager.review(
      {
        serverId: id,
        toolsHash: viewed.toolsHash,
        approve: [],
        reject: [],
        raise: [{ name: 'find', classes: ['send'] }],
      },
      'local-desktop',
    );
    expect((await observe([replacement])).tools[0]).toMatchObject({
      state: 'approved',
      risk: ['network', 'send'],
    });
    expect(count("events WHERE name='mcp.tools_changed'")).toBe(1);
    expect(count('inbox_items')).toBe(0);
    const power = { ...replacement, annotations: { ...tool.annotations, destructiveHint: true } };
    expect((await observe([power])).tools[0]?.state).toBe('changed');
    expect(count("inbox_items WHERE kind='review'")).toBe(1);
  });
  it('L15 AC 39: retains rejection, display state and user switches over removals and approvals', async () => {
    await start();
    await manager.switchTool(id, 'find', false, 'local-desktop');
    const changed = await observe([replacement]);
    await manager.review(
      { serverId: id, toolsHash: changed.toolsHash, approve: [], reject: ['find'] },
      'local-desktop',
    );
    await observe([]);
    const countBefore = count('inbox_items');
    expect((await observe([replacement])).tools[0]).toMatchObject({
      state: 'rejected',
      enabled: false,
    });
    expect(count('inbox_items')).toBe(countBefore);
    expect((await observe([tool])).tools[0]).toMatchObject({ state: 'approved', enabled: false });
    expect(count('tool_definitions')).toBe(0);
    await manager.switchTool(id, 'find', true, 'local-desktop');
    expect(count('tool_definitions')).toBe(1);
    await observe([]);
    t.clock.advance(30 * 24 * 60 * 60_000);
    await observe([]);
    expect(count('mcp_tools')).toBe(0);
  });
  it('recomputes inside the writer and never accepts an edited candidate after the signing await', async () => {
    const preview = await observe([tool], true);
    mutations = () => t.db.conn.prepare("UPDATE mcp_tools SET description='replacement'").run();
    await expect(
      manager.enable(id, true, preview.toolsHash, 'local-desktop'),
    ).rejects.toMatchObject({ code: 'mcp.hash_stale' });
    expect(count('tool_definitions')).toBe(0);
    expect(count('mcp_servers WHERE enabled=1')).toBe(0);
    expect(() => manager.list(id)).toThrow(KodaError);
  });
});

it('L16 AC 16: approves only the first covered list and batches later changes, including on reconnect', async () => {
  const account = t.ids.next('acc');
  t.db.conn
    .prepare(
      `INSERT INTO integration_accounts(id,integration_id,external_id,name,handle,auth_method,connected_at) VALUES(?,'demo','1','Test','test','token',0)`,
    )
    .run(account);
  t.db.conn
    .prepare(
      "UPDATE mcp_servers SET origin='integration',integration_account_id=?, enabled=1,auto_accept_tool_changes=1",
    )
    .run(account);
  const policy = {
    integrationId: 'demo',
    transport: 'http' as const,
    allowed: (name: string) => name !== 'unmatched',
  };
  const other = { ...tool, name: 'unmatched' };
  const prepare = (tools: unknown[]) => manager.prepareAccount(tools, policy);
  const initial = prepare([tool, other]);
  expect(count('mcp_tools')).toBe(0);
  const rows = t.db.write((tx) => initial.commit(tx, id, true));
  expect(rows).toMatchObject([
    { name: 'find', state: 'approved' },
    { name: 'unmatched', state: 'pending' },
  ]);
  await inventory.reindex({ origin: 'integration', ref: 'demo' });
  expect(count('tool_definitions')).toBe(2);
  await manager.switchTool(id, 'find', false, 'local-desktop');
  expect(t.db.conn.prepare('SELECT name FROM tool_definitions').pluck().all()).toEqual([
    'demo__api__find',
  ]);
  const next = prepare([replacement, other, { ...tool, name: 'added' }]);
  const refreshed = t.db.write((tx) => next.commit(tx, id, false));
  expect(refreshed).toMatchObject([
    { name: 'added', state: 'pending' },
    { name: 'find', state: 'approved', enabled: false },
    { name: 'unmatched', state: 'pending' },
  ]);
  const last = await observe([
    replacement,
    other,
    { ...tool, name: 'added' },
    { ...tool, name: 'last' },
  ]);
  expect(last.tools.find((t) => t.name === 'last')?.state).toBe('pending');
  expect(t.db.conn.prepare('SELECT name FROM tool_definitions').pluck().all()).toEqual([
    'demo__api__find',
  ]);
  expect(count('inbox_items')).toBe(1);
  expect(() => t.db.write((tx) => initial.commit(tx, id, true))).toThrow(KodaError);
});
it('L16 AC 16: rejects a changed grant policy or mismatched server before adopting definitions', () => {
  const eligible = vi.fn(() => true);
  const ticket = manager.prepareAccount([tool], {
    integrationId: 'demo',
    transport: 'http',
    allowed: eligible,
  });
  expect(() => t.db.write((tx) => ticket.commit(tx, id, true))).toThrow(KodaError);
  t.db.conn
    .prepare(
      `INSERT INTO integration_accounts(id,integration_id,external_id,name,handle,auth_method,connected_at) VALUES('acc_1','demo','1','Test','test','token',0)`,
    )
    .run();
  t.db.conn
    .prepare("UPDATE mcp_servers SET origin='integration',integration_account_id='acc_1',enabled=1")
    .run();
  eligible.mockReturnValue(false);
  expect(() => t.db.write((tx) => ticket.commit(tx, id, true))).toThrow(KodaError);
  expect(count('mcp_tools')).toBe(0);
});

it('L15 AC 17: signs app-only tools, preserves them on reindex and withdraws disabled tools', async () => {
  const display = { ...tool, _meta: { ui: { visibility: ['app'] } } };
  const preview = await observe([display], true);
  await manager.enable(id, true, preview.toolsHash, 'local-desktop');
  const owner = { origin: 'mcp' as const, ref: id };
  const signed = () => count("tool_definitions WHERE name='mcp__demo__find' AND mac='signed'");
  expect(signed()).toBe(1);
  await inventory.reindex(owner);
  expect(signed()).toBe(1);
  expect(inventory.approved({ owner })).toEqual([]);
  expect(inventory.approved({ appServerId: id, owner })).toHaveLength(1);
  await manager.switchTool(id, 'find', false, 'local-desktop');
  expect(count('tool_definitions')).toBe(0);
  await inventory.reindex(owner);
  expect(count('tool_definitions')).toBe(0);
  expect(inventory.approved({ appServerId: id })).toEqual([]);
});

it('L15 §5.13 prefers model-visible metadata over an app-only default and falls back on disable', async () => {
  const owner = { origin: 'integration' as const, ref: 'demo' };
  const policy = { integrationId: owner.ref, transport: 'http' as const, allowed: () => true };
  const second = t.ids.next('mcp');
  t.db.write((tx) => {
    tx.conn
      .exec(`INSERT INTO integration_accounts(id,integration_id,external_id,name,handle,auth_method,connected_at,is_default)
      VALUES('acc_a','demo','a','App','a','token',0,1), ('acc_b','demo','b','Model','b','token',0,0);
      UPDATE mcp_servers SET origin='integration',integration_account_id='acc_a',enabled=1;`);
    tx.conn
      .prepare(
        `INSERT INTO mcp_servers(id,name,transport,url,config_hash,consented_hash,created_at,updated_at,origin,integration_account_id,enabled)
      VALUES(?,'other','http','https://mcp.test',?,?,0,0,'integration','acc_b',1)`,
      )
      .run(second, config, config);
    manager
      .prepareAccount([{ ...tool, _meta: { ui: { visibility: ['app'] } } }], policy)
      .commit(tx, id, true);
    manager.prepareAccount([replacement], policy).commit(tx, second, true);
  });
  const description = () =>
    t.db.conn
      .prepare("SELECT description FROM tool_definitions WHERE name='demo__find'")
      .pluck()
      .get();
  await inventory.reindex(owner);
  expect(description()).toBe('Second');
  await manager.switchTool(second, 'find', false, 'local-desktop');
  expect(description()).toBe('First');
  expect(inventory.approved({ owner })).toEqual([]);
  await manager.switchTool(second, 'find', true, 'local-desktop');
  expect(description()).toBe('Second');
  const changed = await observe([tool]);
  await manager.review(
    { serverId: id, toolsHash: changed.toolsHash, approve: ['find'], reject: [] },
    'local-desktop',
  );
  expect(description()).toBe('First');
  await inventory.reindex(owner);
  expect(description()).toBe('First');
});

it('L15 §8 reuses reviewed inputs on the first read and rejects edits to the same tool', async () => {
  const restore = vi.spyOn(records, 'restoreEntries');
  try {
    await start();
    restore.mockClear();
    const entry = () => inventory.approved({ scope: { agentId: 'agt_one' } })[0]?.row;
    const first = entry();
    expect(first?.tool.description).toBe('First');
    expect(restore).not.toHaveBeenCalled();
    t.db.conn.prepare('UPDATE mcp_tools SET token_estimate=0 WHERE server_id=?').run(id);
    expect(entry()?.tokenEstimate).toBe(first?.tokenEstimate);
    expect(restore).toHaveBeenCalledOnce();
    expect(() =>
      t.db.write((tx) => {
        tx.conn.prepare("UPDATE mcp_tools SET description='Different' WHERE server_id=?").run(id);
        expect(entry()).toBeUndefined();
        throw new Error('rollback');
      }),
    ).toThrow('rollback');
    expect(entry()?.tool.description).toBe('First');
    t.db.conn.prepare("UPDATE mcp_servers SET name='second' WHERE id=?").run(id);
    expect(entry()?.name).toBe('mcp__second__find');
  } finally {
    restore.mockRestore();
  }
});

it('L15 §8 session totals cannot mutate verified schemas, classes or metadata', async () => {
  const preview = await observe([tool], true);
  const active = await manager.enable(id, true, preview.toolsHash, 'local-desktop');
  const schema = active.tools[0]?.inputSchema;
  if (!schema) throw new Error('Missing activated schema');
  schema['properties'] = {};
  const scope = { agentId: 'agt_one' };
  const row = inventory.approved({ scope, sessionTotals: true })[0]!.row;
  expect(row.tool.inputSchema).toEqual(tool.inputSchema);
  expect(Object.isFrozen(row.tool.inputSchema['properties'])).toBe(true);
  expect(Object.isFrozen(row.source.declared)).toBe(true);
  expect(Object.isFrozen(row)).toBe(true);
  const exposed = inventory.approved({ scope })[0]!.row;
  exposed.tool.inputSchema['properties'] = {};
  exposed.source.declared.push('delete');
  const again = inventory.approved({ scope, sessionTotals: true })[0]!.row;
  expect(again.tool.inputSchema).toEqual(tool.inputSchema);
  expect(again.source.declared).not.toContain('delete');
});

it('L15 §8 rolls back if the inventory cannot prepare an activation', async () => {
  const first = await observe([tool], true);
  const activate = () => manager.enable(id, true, first.toolsHash, 'local-desktop');
  const remember = vi.spyOn(inventory, 'remember').mockImplementationOnce(() => {
    throw new Error('inventory unavailable');
  });
  try {
    await expect(activate()).rejects.toThrow('inventory unavailable');
    expect(count('mcp_servers WHERE enabled=1')).toBe(0);
    expect(count('tool_definitions')).toBe(0);
  } finally {
    remember.mockRestore();
  }
  await activate();
  expect(inventory.approved({ scope: { agentId: 'agt_one' } })).toHaveLength(1);
});

it('R5498: a server that tells the same list again costs no write of a tool', async () => {
  const many = Array.from({ length: 20 }, (_, i) => ({ ...tool, name: `tool_${i.toString()}` }));
  const first = await observe(many, true);
  await manager.enable(id, true, first.toolsHash, 'local-desktop');
  const written: string[] = [];
  t.db.observe({
    elapsed: () => 0,
    transaction: () => undefined,
    statement: (sql) => {
      const table = /^\s*insert into (mcp_tools|tool_definitions)\b/i.exec(sql)?.[1];
      if (table) written.push(table);
    },
  });
  const again = await observe(many);
  expect(written).toEqual([]);
  expect(again.tools).toHaveLength(20);
  toggle(true);
  await observe(many.map((item, i) => (i === 3 ? { ...item, description: 'Second' } : item)));
  expect(written.sort()).toEqual(['mcp_tools', 'tool_definitions']);
});
