import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { createCommittedSpend, type TreeSpend } from './committed';

/** What hosts may still spend, as a part of the budgets here (L24b §5.17). */

const USD = 1_000_000;
const AGENT = 'agt_1';
const HOST = 'hst_1';

let t: MigratedTestDb;
let trees: Map<string, TreeSpend>;
let committed: ReturnType<typeof createCommittedSpend>;

beforeEach(() => {
  t = migratedTestDb();
  // Only the two tables that are read.
  t.db.conn.pragma('foreign_keys = off');
  trees = new Map();
  committed = createCommittedSpend(
    t.db,
    (id) => trees.get(id) ?? { billedMicro: 0, equivalentMicro: 0 },
  );
});
afterEach(() => t.close());

let ord = 0;
function run(
  id: string,
  row: {
    kind?: string;
    root?: string;
    state?: string;
    run?: number | null;
    period?: number | null;
  } & {
    basis?: string;
    agent?: string;
  } = {},
) {
  ord += 1;
  const { kind = 'root', root = id, state = 'accepted', basis = 'billed', agent = AGENT } = row;
  const { run: cap = null, period = null } = row;
  t.db.write((tx) => {
    tx.conn
      .prepare(
        `insert into runs (id, session_id, conversation_id, agent_id, trigger, initiating_principal,
           queue_ord, runtime, model_id, provider_connection_id, effort, permission_mode,
           root_run_id, queued_at, updated_at)
         values (?, 'ses_1', 'cnv_1', ?, 'user', 'local-desktop', ?, 'native', 'prv_1:m', 'prv_1',
           'medium', 'ask', ?, 0, 0)`,
      )
      .run(id, agent, ord, root);
    tx.conn
      .prepare(
        `insert into host_runs (run_id, host_id, session_id, kind, root_run_id, grants_run_id,
           state, run_cap_micro_usd, period_cap_micro_usd, cap_basis, ended_at, created_at)
         values (?, ?, 'ses_1', ?, ?, ?, ?, ?, ?, ?, 1, 0)`,
      )
      .run(id, HOST, kind, root, root, state, cap, period, basis);
  });
}
const spent = (id: string, billedMicro: number, equivalentMicro = 0) =>
  trees.set(id, { billedMicro, equivalentMicro });

describe('committed spend of hosts', () => {
  it('L24b AC 83: a mirrored cost above the cap leaves nothing committed, never less', () => {
    run('run_a', { run: 3 * USD });
    spent('run_a', 2.5 * USD);
    expect(committed({})).toBe(0.5 * USD);
    spent('run_a', 3 * USD);
    expect(committed({})).toBe(0);
    spent('run_a', 40 * USD);
    expect(committed({})).toBe(0);
    // It takes nothing from what another run has.
    run('run_b', { run: 1 * USD });
    expect(committed({})).toBe(1 * USD);
  });

  it('L24b AC 104: a tree reserves the cap of its root once, an autonomous run nothing', () => {
    run('run_a', { run: 5 * USD });
    run('run_w1', { kind: 'worker', root: 'run_a', run: 5 * USD });
    run('run_w2', { kind: 'worker', root: 'run_a', run: 5 * USD });
    run('run_s', { kind: 'sub', root: 'run_a' });
    expect(committed({})).toBe(5 * USD);
    // What the workers spent is in the sum of the tree.
    spent('run_a', 2 * USD);
    expect(committed({})).toBe(3 * USD);
    run('run_auto', { kind: 'autonomous', run: 9 * USD, period: 9 * USD });
    expect(committed({})).toBe(3 * USD);
  });

  it.each(['tombstoned', 'rejected', 'ended'])('counts nothing for a run that is %s', (state) => {
    run('run_a', { run: 3 * USD, state });
    expect(committed({})).toBe(0);
  });

  it('takes the smaller of the two caps, and nothing where no cap holds', () => {
    run('run_a', { run: 3 * USD, period: 1 * USD, state: 'outbox' });
    run('run_b', { run: null, period: 2 * USD, state: 'dispatching' });
    run('run_c');
    expect(committed({})).toBe(3 * USD);
  });

  it('counts for the agent of the run, not for the run that asks, and in the basis of its cap', () => {
    run('run_a', { run: 3 * USD, basis: 'equivalent' });
    run('run_b', { run: 7 * USD, agent: 'agt_2' });
    spent('run_a', 0.5 * USD, 1 * USD);
    spent('run_b', 0, 1 * USD);
    expect(committed({ agentId: AGENT })).toBe(1.5 * USD);
    expect(committed({ agentId: 'agt_2' })).toBe(7 * USD);
    expect(committed({ exceptRoot: 'run_a' })).toBe(7 * USD);
  });
});
