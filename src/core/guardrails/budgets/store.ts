import * as z from 'zod';
import {
  BudgetSchema,
  type BudgetBasis,
  type BudgetScope,
} from '@koda/contracts/entities/guardrails';
import type { Db } from '../../db';
import type { Narrowings } from '../kill-switch/covered';

/**
 * `budgets` rows (L09 §2.3) as A reads them: every covered value is the narrower of the stored
 * row and its overlay rows in `guardrail_narrowings` (L03 §5.14 item 1), so a narrowing made
 * while the vault was locked applies at once.
 */

export const BUDGETS_TABLE = 'budgets';
/** The seeded ids of L09 §5.13 (migration `20261221000400_guardrails_init`). */
export const DEFAULT_BUDGETS = {
  run: { id: 'bud_00000000000000000000000001', scope: 'run' },
  agentDay: { id: 'bud_00000000000000000000000002', scope: 'agent-day' },
} as const;
export const SEEDED_BUDGET_IDS: ReadonlySet<string> = new Set(
  Object.values(DEFAULT_BUDGETS).map(({ id }) => id),
);

export interface BudgetRow {
  id: string;
  scope: BudgetScope;
  agentId: string | null;
  limitMicroUsd: number;
  limitTokens: number | null;
  basis: BudgetBasis;
  warnRatio: number;
  enabled: boolean;
}

export const TOKEN_RANGE = { min: 100_000, max: 100_000_000 } as const;
const TokenLimit = z.number().int().min(TOKEN_RANGE.min).max(TOKEN_RANGE.max);

const RawRow = z
  .object({
    id: BudgetSchema.shape.id,
    scope: BudgetSchema.shape.scope,
    agent_id: BudgetSchema.shape.agentId,
    limit_micro_usd: BudgetSchema.shape.limitMicroUsd,
    limit_tokens: TokenLimit.nullable(),
    basis: BudgetSchema.shape.basis,
    warn_ratio: BudgetSchema.shape.warnRatio,
    enabled: z.union([z.literal(0), z.literal(1)]),
  })
  .refine(
    (row) =>
      (row.scope === 'run' || row.limit_tokens === null) &&
      (row.scope !== 'workspace-month' || row.agent_id === null),
  );

const COLUMNS = 'id, scope, agent_id, limit_micro_usd, limit_tokens, basis, warn_ratio, enabled';

/** The covered columns in their canonical order (the `COVERED_ROWS` entry M registers). */
export function coveredValues(row: BudgetRow): Record<string, unknown> {
  return {
    scope: row.scope,
    agent_id: row.agentId,
    limit_micro_usd: row.limitMicroUsd,
    limit_tokens: row.limitTokens,
    basis: row.basis,
    warn_ratio: row.warnRatio,
    enabled: row.enabled ? 1 : 0,
  };
}

const lowerOrSet = (a: number | null, b: number | null) =>
  a === null ? b : b === null ? a : Math.min(a, b);

/** `narrower(column, a, b)` for `budgets` (L03 §5.14): the value that allows less. */
export function narrowBudget(row: BudgetRow, col: string, value: unknown): BudgetRow {
  switch (col) {
    case 'limit_micro_usd':
      return typeof value === 'number' && BudgetSchema.shape.limitMicroUsd.safeParse(value).success
        ? { ...row, limitMicroUsd: Math.min(row.limitMicroUsd, value) }
        : row;
    case 'limit_tokens':
      return row.scope === 'run' && typeof value === 'number' && TokenLimit.safeParse(value).success
        ? { ...row, limitTokens: lowerOrSet(row.limitTokens, value) }
        : row;
    case 'enabled':
      return value === 1 || value === true ? { ...row, enabled: true } : row;
    case 'basis':
      return value === 'equivalent' ? { ...row, basis: 'equivalent' } : row;
    case 'warn_ratio':
      return typeof value === 'number' && BudgetSchema.shape.warnRatio.safeParse(value).success
        ? { ...row, warnRatio: Math.min(row.warnRatio, value) }
        : row;
    default:
      return row;
  }
}

export interface BudgetStore {
  get(id: string): BudgetRow | undefined;
  all(): BudgetRow[];
  /** The row of `(scope, agentId)` itself (not the default it falls back to). */
  own(scope: BudgetScope, agentId: string | null): BudgetRow | undefined;
  /** The row that applies to `agentId` for `scope`: its own, else the default (agent NULL). */
  effective(scope: BudgetScope, agentId: string): BudgetRow | undefined;
}

/** The seeded limits of L09 §5.13 by scope: the strict side a malformed merged row falls to. */
const SEEDED_LIMITS: Partial<Record<BudgetScope, { micro: number; tokens: number | null }>> = {
  run: { micro: 5_000_000, tokens: 2_000_000 },
  'agent-day': { micro: 25_000_000, tokens: null },
};

/**
 * A stored row whose verified read does not parse (adv-m3 round 2 tools #2, N13): never the raw
 * row, but the narrower of it and its scope's seeded row — enabled, the lower limits, the
 * narrower basis and warn ratio.
 */
function strictOf(found: z.infer<typeof RawRow>): z.infer<typeof RawRow> {
  const seeded = SEEDED_LIMITS[found.scope] ?? {
    micro: found.limit_micro_usd,
    tokens: found.limit_tokens,
  };
  return {
    ...found,
    limit_micro_usd: Math.min(found.limit_micro_usd, seeded.micro),
    limit_tokens: lowerOrSet(found.limit_tokens, seeded.tokens),
    basis: 'equivalent',
    warn_ratio: Math.min(found.warn_ratio, 0.8),
    enabled: 1,
  };
}

export function createBudgetStore(
  db: Db,
  narrowings: Narrowings,
  verified?: (id: string) => Record<string, unknown> | null | undefined,
  /**
   * M's rows verified or signed earlier and deleted since (adv-m3 round 2 tools N9): a budget
   * deleted after the load keeps limiting at its last verified values until the load restores it.
   */
  missing?: () => readonly Record<string, unknown>[],
): BudgetStore {
  const c = db.conn;
  const getStmt = c.prepare(`select ${COLUMNS} from budgets where id = ?`);
  const allStmt = c.prepare(`select ${COLUMNS} from budgets order by scope, agent_id, id`);
  const ownStmt = c.prepare(
    `select ${COLUMNS} from budgets where scope = ? and ifnull(agent_id, '') = ?`,
  );
  const toRow = (r: z.infer<typeof RawRow>): BudgetRow => {
    let row: BudgetRow = {
      id: r.id,
      scope: r.scope,
      agentId: r.agent_id,
      limitMicroUsd: r.limit_micro_usd,
      limitTokens: r.limit_tokens,
      basis: r.basis,
      warnRatio: r.warn_ratio,
      enabled: r.enabled === 1,
    };
    for (const n of narrowings.of(BUDGETS_TABLE, row.id)) row = narrowBudget(row, n.col, n.value);
    return row;
  };
  const read = (raw: unknown): BudgetRow | undefined => {
    if (raw === undefined) return undefined;
    const found = RawRow.parse(raw);
    // A row changed in the database after the load is read as M's reset of it (adv-m3 tools #2).
    if (!verified) return toRow(found);
    // Only a complete row is evidence. Filling gaps from the raw row could restore an unchecked
    // disabled flag, higher limit or weaker basis after a failed verification.
    const parsed = RawRow.safeParse(verified(found.id));
    return toRow(parsed.success && parsed.data.id === found.id ? parsed.data : strictOf(found));
  };
  const deleted = (): BudgetRow[] =>
    (missing?.() ?? []).flatMap((m) => {
      const parsed = RawRow.safeParse(m);
      return parsed.success ? [toRow(parsed.data)] : [];
    });
  const own = (scope: BudgetScope, agentId: string | null) => {
    // SQL scopes are also covered. A moved row or a new id in its slot cannot displace it.
    const retained = deleted().find((row) => row.scope === scope && row.agentId === agentId);
    if (retained) return retained;
    const row = read(ownStmt.get(scope, agentId ?? ''));
    return row?.scope === scope && row.agentId === agentId ? row : undefined;
  };
  return {
    get: (id) => read(getStmt.get(id)) ?? deleted().find((r) => r.id === id),
    all: () => {
      const rows = allStmt
        .all()
        .map((raw) => read(raw))
        .filter((r): r is BudgetRow => r !== undefined);
      const retained = deleted();
      const remaining = rows.filter(
        (row) =>
          !retained.some(
            (r) => r.id === row.id || (r.scope === row.scope && r.agentId === row.agentId),
          ),
      );
      return [...remaining, ...retained];
    },
    own,
    effective: (scope, agentId) => own(scope, agentId) ?? own(scope, null),
  };
}
