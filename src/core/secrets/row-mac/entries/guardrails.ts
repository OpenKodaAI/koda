import type Database from 'better-sqlite3';
import { BudgetSchema } from '@koda/contracts/entities/guardrails';
import type { CoveredEntry, CoveredValue, Row } from '../types';
import { byOrder, defaultEntry, grantEntry, lowerNumber } from './helpers';

/**
 * L09's covered tables (L09 §5.19, L03 §5.14 table): `guardrail_rules` (grant, `ask` rows kept),
 * `egress_hosts` (grant, `default` rows reset to the compiled list), `budgets` (default, seeded
 * rows), `unsandboxed_targets` (default, no seeded row) and `guardrail_state` (the state holder).
 * Registered at M3 by package M on L09's behalf until `core/guardrails` registers them itself.
 */

const keepFirst = (a: CoveredValue): CoveredValue => a;
const lowerFlag = byOrder([0, 1]);
const nullFirst = (a: CoveredValue, b: CoveredValue): CoveredValue =>
  a === null || b === null ? null : a;

export const guardrailRulesEntry: CoveredEntry = grantEntry({
  table: 'guardrail_rules',
  owner: 'L09 §2.1',
  key: ['id'],
  columns: [
    'agent_id',
    'automation_id',
    'effect',
    'matcher',
    'tool_name',
    'applies_unattended',
    'status',
    'source',
    'created_by',
    'enabled',
    'created_at',
  ],
  narrower(column, a, b) {
    if (column === 'effect') return byOrder(['ask', 'allow'])(a, b);
    if (column === 'enabled' || column === 'applies_unattended') return lowerFlag(a, b);
    return keepFirst(a);
  },
  // An `ask` rule can only narrow: kept (and signed) by every reset (core5#11).
  keep: (row) => row.effect === 'ask',
});
// Deleted after the load (N9): an `ask` rule keeps applying and is restored; an `allow` is gone.
guardrailRulesEntry.restoresDeleted = (row) => row.effect === 'ask';
guardrailRulesEntry.restoreRow = (conn, known) =>
  known.effect === 'ask' && agentExists(conn, known.agent_id ?? null) ? { ...known } : null;

/** L09 §5.11 compiled default egress list (the seeded rows of `20261221000400`). */
export const DEFAULT_EGRESS: ReadonlyMap<string, 'fetch-only' | 'write-capable'> = new Map([
  ['pypi.org', 'fetch-only'],
  ['files.pythonhosted.org', 'fetch-only'],
  ['static.crates.io', 'fetch-only'],
  ['index.crates.io', 'fetch-only'],
  ['repo.maven.apache.org', 'fetch-only'],
  ['codeload.github.com', 'fetch-only'],
  ['objects.githubusercontent.com', 'fetch-only'],
  ['registry.npmjs.org', 'write-capable'],
  ['registry.yarnpkg.com', 'write-capable'],
  ['crates.io', 'write-capable'],
  ['rubygems.org', 'write-capable'],
  ['github.com', 'write-capable'],
  ['gitlab.com', 'write-capable'],
  ['proxy.golang.org', 'write-capable'],
  ['sum.golang.org', 'write-capable'],
]);

const egressBase = grantEntry({
  table: 'egress_hosts',
  owner: 'L09 §2.4',
  key: ['id'],
  columns: ['host', 'class', 'scope', 'scope_id', 'source'],
  narrower: (column, a, b) =>
    column === 'class' ? byOrder(['fetch-only', 'write-capable'])(a, b) : keepFirst(a),
});

export const egressHostsEntry: CoveredEntry = {
  ...egressBase,
  // A grant: a deleted host only narrows (N9); the load reports it.
  restoresDeleted: () => false,
  // User rows deleted; `default` rows reset to the compiled list (L03 §5.14 table).
  sanitize(found) {
    const compiled =
      found.source === 'default' && found.scope === 'global' && typeof found.host === 'string'
        ? DEFAULT_EGRESS.get(found.host)
        : undefined;
    if (!compiled) return { action: 'removed', row: null };
    const row: Row = { ...found, class: compiled, scope_id: null };
    return {
      action: found.class === compiled ? 'kept_narrower' : 'reset_to_default',
      row,
    };
  },
};

/** The seeded budgets (L09 §5.13; `20261221000400`). */
export const SEEDED_BUDGETS: readonly Row[] = [
  {
    id: 'bud_00000000000000000000000001',
    scope: 'run',
    agent_id: null,
    limit_micro_usd: 5_000_000,
    limit_tokens: 2_000_000,
    basis: 'equivalent',
    warn_ratio: 0.8,
    enabled: 1,
    created_at: 0,
    updated_at: 0,
  },
  {
    id: 'bud_00000000000000000000000002',
    scope: 'agent-day',
    agent_id: null,
    limit_micro_usd: 25_000_000,
    limit_tokens: null,
    basis: 'billable',
    warn_ratio: 0.8,
    enabled: 1,
    created_at: 0,
    updated_at: 0,
  },
];

export const budgetsEntry: CoveredEntry = defaultEntry({
  table: 'budgets',
  scopeOf: (row) => JSON.stringify([row.scope, row.agent_id]),
  owner: 'L09 §2.3',
  key: ['id'],
  columns: [
    'scope',
    'agent_id',
    'limit_micro_usd',
    'limit_tokens',
    'basis',
    'warn_ratio',
    'enabled',
  ],
  narrower(column, a, b) {
    switch (column) {
      case 'limit_micro_usd':
      case 'limit_tokens':
      case 'warn_ratio':
        return lowerNumber(a, b);
      case 'basis':
        return byOrder(['equivalent', 'billable'])(a, b);
      case 'enabled':
        // An enabled budget limits more; only 0 and 1 are values (adv-m3 tools #1).
        return byOrder([1, 0])(a, b);
      default:
        return keepFirst(a);
    }
  },
  // SQLite's CHECK constraints also apply to a repair. A foreign overlay outside the domain
  // must never poison a read or prevent the next covered write from committing.
  acceptsOverlay(row, column, value) {
    if (column === 'limit_micro_usd')
      return BudgetSchema.shape.limitMicroUsd.safeParse(value).success;
    if (column === 'warn_ratio') return BudgetSchema.shape.warnRatio.safeParse(value).success;
    if (column === 'limit_tokens') {
      return (
        value === null ||
        (row.scope === 'run' &&
          typeof value === 'number' &&
          Number.isInteger(value) &&
          value >= 100_000 &&
          value <= 100_000_000)
      );
    }
    return true;
  },
  // A per-agent row narrows against the seeded row of its scope, so a lower limit is kept.
  defaultFor(row) {
    const seeded = SEEDED_BUDGETS.find((s) => s.scope === row.scope);
    if (!seeded) return { ...row, enabled: 1 };
    return {
      ...seeded,
      id: row.id ?? null,
      scope: row.scope ?? null,
      agent_id: row.agent_id ?? null,
    };
  },
  seeded: () => SEEDED_BUDGETS,
});
// A budget deleted after the load is restored at its last verified values (N9), unless its
// agent is gone (a cascade). The repair retires an unverified replacement occupying its scope.
budgetsEntry.restoreRow = (conn, known) => {
  const agentId = known.agent_id ?? null;
  if (!agentExists(conn, agentId)) return null;
  return { ...known, created_at: 0, updated_at: 0 };
};

/** A row naming an agent can only be restored while the agent exists (its FK). */
function agentExists(conn: Database.Database, agentId: CoveredValue): boolean {
  if (agentId === null) return true;
  return conn.prepare('select 1 from agents where id = ?').get(agentId) !== undefined;
}

export function unsandboxedTargetsEntry(platform: string): CoveredEntry {
  return defaultEntry({
    table: 'unsandboxed_targets',
    owner: 'L09 §2.4',
    key: ['target_key'],
    columns: ['allow_unsandboxed', 'ack_at', 'ack_source'],
    narrower: (column, a, b) =>
      column === 'allow_unsandboxed' ? lowerFlag(a, b) : nullFirst(a, b),
    // `local` on `win32` defaults to allowed; every other target to 0 (core5#7). No seeded row.
    defaultFor: (row) => ({
      target_key: row.target_key ?? null,
      allow_unsandboxed: row.target_key === 'local' && platform === 'win32' ? 1 : 0,
      ack_at: null,
      ack_source: null,
    }),
    deleteAtDefault: true,
    // A non-default row deleted after the load is restored (N9): all its columns are covered.
    restoreRow: (_conn, known) => ({ ...known }),
  });
}

export const guardrailStateEntry: CoveredEntry = {
  ...defaultEntry({
    table: 'guardrail_state',
    owner: 'L09 §2.4',
    key: ['id'],
    columns: ['kill_engaged', 'engaged_at', 'engaged_by', 'review_pending'],
    defaults: { kill_engaged: 0, engaged_at: null, engaged_by: null, review_pending: 0 },
    narrower(column, a, b) {
      if (column === 'kill_engaged' || column === 'review_pending') return byOrder([1, 0])(a, b);
      return a === null ? b : a;
    },
  }),
  role: 'state',
};
