import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { timed } from '../../../../test/fixtures/m5-workload';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { createEventStore } from '../../db';
import { KodaError } from '../../kernel';
import { createInbox } from '../../inbox';
import { definition } from './definition';
import { createInventory } from './inventory';
import { accept, save, type PolicyClasses } from './records';

let t: MigratedTestDb;
const scope = { agentId: 'agt_one' };
const config = 'a'.repeat(64);
beforeEach(() => {
  t = migratedTestDb();
});
afterEach(() => t.close());

function inventory(policy: PolicyClasses = () => null) {
  return createInventory({
    ...t,
    events: createEventStore(t),
    inbox: createInbox({ ...t, bus: { emit: vi.fn() } }),
    signing: {
      unlocked: vi.fn(),
      write: vi.fn(),
      apply: vi.fn(),
      remove: vi.fn(),
      signStored: vi.fn(),
    },
    policy,
  });
}

function seed(name: string, count = 1, account: string | null = null, visibility?: unknown) {
  const id = t.ids.next('mcp');
  const prefix = account ? 'demo' : 'mcp__' + name;
  const rows = Array.from({ length: count }, (_, i) => {
    const tool = {
      name: 'find_' + i,
      ...(visibility === undefined ? {} : { _meta: { ui: { visibility } } }),
      description: 'Find an item by its title.',
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: 'object',
        properties: { title: { type: 'string' } },
        required: ['title'],
      },
    };
    return accept({
      ...definition(tool, { prefix, transport: 'http' }),
      state: 'pending',
      approvedHash: null,
      approved: null,
      rejectedHash: null,
      enabled: true,
      seenAt: 0,
      raised: [],
    });
  });
  t.db.write((tx) => {
    if (account)
      tx.conn
        .prepare(
          `INSERT INTO integration_accounts(id,integration_id,external_id,name,handle,auth_method,connected_at)
      VALUES(?,'demo',?,'Test','test','token',0)`,
        )
        .run(account, account);
    tx.conn
      .prepare(
        `INSERT INTO mcp_servers(id,name,origin,integration_account_id,transport,url,enabled,config_hash,consented_hash,created_at,updated_at)
      VALUES(?,?,?,?,'http','https://mcp.test',1,?,?,0,0)`,
      )
      .run(id, name, account ? 'integration' : 'user', account, config, config);
    save(tx, id, rows);
  });
  return id;
}

it('L15 AC 5: withdraws stale definitions after an external edit even on an exact lookup', () => {
  const id = seed('demo', 2);
  const { approved } = inventory();
  const name = 'mcp__demo__find_0';
  expect(approved({ scope })).toHaveLength(2);
  const other = new Database(t.file);
  try {
    other.prepare("UPDATE mcp_tools SET description='Changed' WHERE name='find_1'").run();
    expect(approved({ scope, name })).toEqual([]);
    expect(approved({ scope })).toEqual([]);
    expect(() => approved({ owner: { origin: 'mcp', ref: id } })).toThrow(
      expect.objectContaining({ code: 'mcp.hash_stale' }),
    );
  } finally {
    other.close();
  }
});

it('L15 AC 23: reads manual risk raises and never reuses altered approval evidence', () => {
  seed('demo');
  const { approved } = inventory();
  expect(approved({ scope })[0]?.row.risk).toEqual(['network']);
  t.db.conn.prepare('UPDATE mcp_tools SET risk_json=?').run(JSON.stringify(['delete']));
  expect(approved({ scope })[0]?.row.risk).toContain('delete');
  t.db.conn.prepare("UPDATE mcp_tools SET approved_definition_json='{}'").run();
  expect(approved({ scope })).toEqual([]);
});

it('L15 AC 39: observes switches and removals, including rollback, without sharing caller state', () => {
  seed('demo');
  const { approved } = inventory();
  const [first] = approved({ scope });
  if (!first) throw new Error('missing fixture');
  first.row.tool.inputSchema['properties'] = {};
  first.row.risk.push('delete');
  first.server.enabled = 0;
  expect(approved({ scope })[0]).toMatchObject({
    server: { enabled: 1 },
    row: {
      risk: ['network'],
      tool: { inputSchema: { properties: { title: { type: 'string' } } } },
    },
  });
  expect(() =>
    t.db.write((tx) => {
      tx.conn.prepare('UPDATE mcp_tools SET user_enabled=0').run();
      expect(approved({ scope })).toEqual([]);
      throw new Error('rollback');
    }),
  ).toThrow('rollback');
  expect(approved({ scope })).toHaveLength(1);
  t.db.conn
    .prepare("UPDATE mcp_servers SET scope_kind='project',scope_id='rep_one',name='renamed'")
    .run();
  expect(approved({ scope })).toEqual([]);
  expect(approved({ scope: { ...scope, projectId: 'rep_one' } })[0]?.row.name).toBe(
    'mcp__renamed__find_0',
  );
  const requested = 'mcp__renamed__find_0';
  for (const projectId of ['rep_other', undefined]) {
    const current = projectId ? { ...scope, projectId } : { ...scope };
    expect(approved({ scope: current })).toEqual([]);
    expect(approved({ scope: current, name: requested })).toEqual([]);
  }
  expect(approved({ scope: { ...scope, projectId: 'rep_one' }, name: requested })).toHaveLength(1);
  t.db.conn.prepare("UPDATE mcp_tools SET state='removed'").run();
  expect(approved()).toEqual([]);
  t.db.conn.prepare('DELETE FROM mcp_servers').run();
  expect(approved()).toEqual([]);
});

it('L15 AC 5 isolates a withdrawn catalogue entry but refuses to reindex its old grants', () => {
  seed('ordinary');
  seed('withdrawn', 1, 'acc_retired');
  const { approved } = inventory(() => {
    throw new KodaError('integrations.not_found');
  });
  expect(approved({ scope }).map((item) => item.server.name)).toEqual(['ordinary']);
  expect(() => approved({ owner: { origin: 'integration', ref: 'demo' } })).toThrow(
    expect.objectContaining({ code: 'mcp.hash_stale' }),
  );
});

it('L15 §8 rechecks live integration policy and connected default order, keeping owner reindex independent', () => {
  seed('alpha', 1, 'acc_a');
  seed('beta', 1, 'acc_b');
  let readOnly = true;
  const { approved } = inventory(() => ({ classes: readOnly ? [] : ['write'], readOnly }));
  const name = 'demo__find_0';
  expect(approved({ scope, name })[0]?.row.risk).toEqual(['network']);
  readOnly = false;
  t.db.conn.prepare("UPDATE integration_accounts SET is_default=1 WHERE id='acc_b'").run();
  expect(approved({ scope, name })[0]).toMatchObject({
    server: { integration_account_id: 'acc_b' },
    row: { risk: expect.arrayContaining(['write']) },
  });
  t.db.conn.prepare("UPDATE integration_accounts SET status='expired' WHERE id='acc_b'").run();
  expect(approved({ scope, name }).map((x) => x.server.integration_account_id)).toEqual(['acc_a']);
  t.db.conn.prepare("UPDATE integration_accounts SET status='error'").run();
  expect(approved({ scope })).toEqual([]);
  expect(approved({ owner: { origin: 'integration', ref: 'demo' } })).toHaveLength(2);
  t.db.conn.pragma('foreign_keys=OFF');
  t.db.conn.prepare('DELETE FROM integration_accounts').run();
  expect(approved()).toEqual([]);
});

it('L15 §8 never mixes two revisions when an account disappears midway through listing', () => {
  seed('alpha', 1, 'acc_a');
  seed('beta', 1, 'acc_b');
  const other = new Database(t.file);
  try {
    other.pragma('foreign_keys=ON');
    let removed = false;
    const { approved } = inventory(() => {
      if (!removed) {
        removed = true;
        other.prepare("DELETE FROM integration_accounts WHERE id='acc_b'").run();
      }
      return null;
    });
    const accounts = () => approved({ scope }).map((x) => x.server.integration_account_id);
    expect(accounts()).toEqual(['acc_a', 'acc_b']);
    expect(accounts()).toEqual(['acc_a']);
  } finally {
    other.close();
  }
});

it.runIf(process.env['KODA_MCP_INVENTORY_PERF'] === '1')(
  'L15 §8 measures scoped reads for 500 reviewed user tools',
  async () => {
    seed('alpha', 200);
    seed('beta', 200);
    seed('gamma', 100);
    async function profile(name?: string) {
      const { approved } = inventory();
      const input = name ? { scope, name } : { scope };
      let start = 0;
      const timings = await timed(() => {
        const entries = approved(input);
        if (entries.length !== (name ? 1 : 500)) throw new Error('wrong inventory size');
        if (!start) start = performance.now();
      });
      return { ...timings, readsPerSecond: (1000 * timings.n) / (performance.now() - start) };
    }
    console.warn(
      'MCP inventory',
      JSON.stringify({ listing: await profile(), lookup: await profile('mcp__beta__find_199') }),
    );
  },
);

it.each([
  [undefined, 1, 1],
  [['app'], 0, 1],
  [['model'], 1, 0],
  [['app', 'model'], 1, 1],
  [[], 0, 0],
  ['app', 0, 0],
  [null, 0, 0],
  [['app', 'model', 'other'], 0, 0],
] as const)(
  'L15 AC 17: scopes visibility %j to the producing account',
  (visibility, model, app) => {
    const id = seed('one', 1, 'acc_a', visibility);
    const other = seed('two', 1, 'acc_b');
    const { approved } = inventory();
    const name = 'demo__find_0';
    expect(approved({ name, scope }).filter((x) => x.server.id === id)).toHaveLength(model);
    const selected = approved({ appServerId: id, name, scope });
    expect(selected).toHaveLength(app);
    expect(selected.every((x) => x.server.id === id)).toBe(true);
    expect(approved({ appServerId: other, name, scope }).map((x) => x.server.id)).toEqual([other]);
    expect(approved({ appServerId: '', name, scope })).toEqual([]);
    expect(approved({ appServerId: id, name: 'absent', scope })).toEqual([]);
    expect(
      approved({ appServerId: id, owner: { origin: 'integration', ref: 'different' } }),
    ).toEqual([]);
    t.db.conn.prepare("UPDATE integration_accounts SET status='expired' WHERE id='acc_b'").run();
    expect(approved({ appServerId: other })).toEqual([]);
    t.db.conn.prepare("UPDATE mcp_servers SET scope_kind='agent', scope_id='agt_two'").run();
    expect(approved({ appServerId: id, name, scope })).toEqual([]);
  },
);
