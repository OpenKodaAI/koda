import { afterEach, beforeEach, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { createEnvelopeSpend, shareOf } from './envelopes';
import { either, type HeldEnvelope } from './held';

/** The rest of the share of each host counts as spent here (L24b §5.33.7). */

const USD = 1_000_000;
let t: MigratedTestDb;
beforeEach(() => {
  t = migratedTestDb();
  // Only the tables that are read.
  t.db.conn.pragma('foreign_keys = off');
});
afterEach(() => t.close());

const insert = (table: string, row: Record<string, unknown>) =>
  t.db.write((tx) => {
    const needed = tx.conn.pragma(`table_info(${table})`) as {
      name: string;
      notnull: number;
      dflt_value: unknown;
      type: string;
    }[];
    const full: Record<string, unknown> = {};
    for (const { name, notnull, dflt_value: preset, type } of needed)
      if (name in row) full[name] = row[name];
      else if (notnull && preset === null) full[name] = type === 'INTEGER' ? 0 : name;
    const names = Object.keys(full);
    tx.conn.pragma('ignore_check_constraints = on');
    tx.conn
      .prepare(
        `insert into ${table} (${names.map((n) => `"${n}"`).join(', ')}) values (${names.map(() => '?').join(', ')})`,
      )
      .run(Object.values(full));
  });
function host(id: string, more: object = {}, agents = ['agt_1']) {
  insert('hosts', {
    ...{ id, name: id, name_key: id, namespace: id, kind: 'ssh', autonomy: 'on' },
    ...{ autonomy_envelope_pct: 20, ...more },
  });
  insert('host_installs', {
    ...{ install_id: `ins_${id}`, host_id: id, automation_id: `aut_${id}` },
    facts_json: JSON.stringify({ agentIds: agents }),
  });
  insert('host_sync', { host_id: id, autonomy_sent: '{}' });
}

it('counts the rest of the share of each host that may fire, for the month and for an agent', () => {
  const spend = createEnvelopeSpend(t.db);
  const month = { limitMicroUsd: 10 * USD, since: 0 };
  expect(spend(month)).toBe(0);
  host('hst_1');
  host('hst_2', { autonomy_envelope_pct: 50 }, ['agt_2']);
  expect(spend(month)).toBe(7 * USD);
  expect(spend({ ...month, agentId: 'agt_1' })).toBe(2 * USD);
  expect(spend({ ...month, agentId: 'agt_9' })).toBe(0);
});

it('counts a host that did not hear yet that it is over, and none that was given up', () => {
  const spend = createEnvelopeSpend(t.db);
  const month = { limitMicroUsd: 10 * USD, since: 0 };
  host('hst_1', { autonomy: 'off' });
  expect(spend(month)).toBe(2 * USD);
  t.db.write((tx) => tx.conn.prepare('update host_sync set autonomy_sent = null').run());
  expect(spend(month)).toBe(0);
  t.db.write((tx) => tx.conn.prepare("update host_sync set autonomy_sent = '{}'").run());
  t.db.write((tx) => tx.conn.prepare('update hosts set abandoned_at = 1').run());
  expect(spend(month)).toBe(0);
});

it('never makes "no limit" of an amount', () => {
  expect(shareOf(10, 5)).toBe(1);
  expect(shareOf(10 * USD, 20)).toBe(2 * USD);
});

it('R5436: counts what the host was told, by the basis of the budget, and the whole share later', () => {
  const spend = createEnvelopeSpend(t.db);
  host('hst_1', { autonomy_envelope_pct: 50 });
  const amounts = (month: number) => ({ agentDay: { agt_1: USD }, workspaceMonth: month * USD });
  const envelope: HeldEnvelope = {
    ...{ ...amounts(4), since: { agentDay: 100, workspaceMonth: 100 }, next: amounts(10) },
  };
  const tell = (one: HeldEnvelope) =>
    t.db.write((tx) =>
      tx.conn
        .prepare('update host_sync set autonomy_sent = ?')
        .run(JSON.stringify({ at: 1, digest: '', envelope: one })),
    );
  tell(envelope);
  insert('host_runs', { host_id: 'hst_1', run_id: 'run_1', kind: 'autonomous' });
  insert('usage_events', {
    ...{ id: 'use_1', root_run_id: 'run_1', agent_id: 'agt_1', at: 150 },
    ...{ source: 'subscription', cost_micro: USD },
  });
  // A lower limit here takes nothing from a host that did not hear of it.
  const month = { limitMicroUsd: 2 * USD, since: 100 };
  expect(spend({ ...month, basis: 'billable' })).toBe(4 * USD);
  expect(spend({ ...month, basis: 'equivalent' })).toBe(3 * USD);
  expect(spend({ ...month, basis: 'equivalent', agentId: 'agt_1' })).toBe(0);
  expect(spend({ ...month, since: 200 })).toBe(10 * USD);

  // Less was said, and no answer came: it has the one or the other.
  const less = { ...amounts(1), since: { agentDay: 100, workspaceMonth: 200 }, next: amounts(2) };
  tell(either(envelope, less));
  expect(spend({ ...month, since: 200 })).toBe(10 * USD);
  expect(either(undefined, less)).toEqual(less);
});
