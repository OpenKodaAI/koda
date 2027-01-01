import type { BudgetBasis, BudgetScope } from '@koda/contracts/entities/guardrails';
import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';
import { KodaError, isKodaError } from '../../kernel';
import type { CompanionWrite } from './ports';
import type { CoveredTicket } from '../kill-switch/covered';
import type { BudgetsContext } from './context';
import { BUDGETS_TABLE, TOKEN_RANGE, coveredValues, narrowBudget, type BudgetRow } from './store';

/**
 * Budget commands (L09 §3.2, §5.13): `setBudget`, `removeBudget`, `Budgets.copyAgentDay` and the
 * run extension of a `budget` approval answered `extend`. Every write of a `budgets` row is a
 * covered write (L03 §5.14) signed through M's ticket; while the vault is not `unlocked` a change
 * that only narrows an existing row goes to the overlay, and anything else fails `vault.locked`.
 */

const USD = 1_000_000;
/** §5.13 money ranges in µUSD. */
export const BUDGET_RANGES: Readonly<Record<BudgetScope, { min: number; max: number }>> = {
  run: { min: 0.01 * USD, max: 1_000 * USD },
  'agent-day': { min: 0.01 * USD, max: 10_000 * USD },
  'workspace-month': { min: 1 * USD, max: 1_000_000 * USD },
};
export { TOKEN_RANGE } from './store';
const DEFAULT_BASIS: Readonly<Record<BudgetScope, BudgetBasis>> = {
  run: 'equivalent',
  'agent-day': 'billable',
  'workspace-month': 'billable',
};

export interface SetBudgetInput {
  scope: BudgetScope;
  agentId?: string | undefined;
  limitMicroUsd: number;
  limitTokens?: number | null | undefined;
  basis?: BudgetBasis | undefined;
  warnRatio?: number | undefined;
  enabled?: boolean | undefined;
}

function outOfRange(field: string): KodaError {
  return new KodaError('budget.out_of_range', { params: { field } });
}

function validate(input: SetBudgetInput): void {
  const range = BUDGET_RANGES[input.scope];
  if (input.limitMicroUsd < range.min || input.limitMicroUsd > range.max) {
    throw outOfRange('limitMicroUsd');
  }
  if (input.scope === 'workspace-month' && input.agentId !== undefined) throw outOfRange('agentId');
  const tokens = input.limitTokens;
  if (tokens !== undefined && tokens !== null) {
    if (input.scope !== 'run') throw outOfRange('limitTokens');
    if (tokens < TOKEN_RANGE.min || tokens > TOKEN_RANGE.max) throw outOfRange('limitTokens');
  }
}

/** The row the input describes, over the existing row or the scope's default. */
function target(
  ctx: BudgetsContext,
  input: SetBudgetInput,
  existing: BudgetRow | undefined,
): BudgetRow {
  const base = existing ?? ctx.store.own(input.scope, null);
  return {
    id: existing?.id ?? ctx.ids.next('bud'),
    scope: input.scope,
    agentId: input.agentId ?? null,
    limitMicroUsd: input.limitMicroUsd,
    limitTokens:
      input.limitTokens !== undefined
        ? input.limitTokens
        : input.scope === 'run'
          ? (base?.limitTokens ?? null)
          : null,
    basis: input.basis ?? base?.basis ?? DEFAULT_BASIS[input.scope],
    warnRatio: input.warnRatio ?? base?.warnRatio ?? 0.8,
    enabled: input.enabled ?? existing?.enabled ?? true,
  };
}

/** The changed covered columns when every one of them narrows `existing`; else null. */
function narrowingOnly(existing: BudgetRow, next: BudgetRow): Record<string, unknown> | null {
  const before = coveredValues(existing);
  const after = coveredValues(next);
  const changed: Record<string, unknown> = {};
  for (const [col, value] of Object.entries(after)) {
    if (before[col] === value) continue;
    const narrowed = coveredValues(narrowBudget(existing, col, value));
    if (narrowed[col] !== value) return null;
    changed[col] = value;
  }
  return changed;
}

function upsert(ctx: BudgetsContext, tx: WriteTx, row: BudgetRow, mac: string): void {
  const now = ctx.clock.now();
  tx.conn
    .prepare(
      `insert into budgets (id, scope, agent_id, limit_micro_usd, limit_tokens, basis, warn_ratio,
         enabled, created_at, updated_at, mac)
       values (@id, @scope, @agentId, @limitMicroUsd, @limitTokens, @basis, @warnRatio,
         @enabled, @now, @now, @mac)
       on conflict (id) do update set limit_micro_usd = excluded.limit_micro_usd,
         limit_tokens = excluded.limit_tokens, basis = excluded.basis,
         warn_ratio = excluded.warn_ratio, enabled = excluded.enabled,
         updated_at = excluded.updated_at, mac = excluded.mac`,
    )
    .run({ ...row, enabled: row.enabled ? 1 : 0, now, mac });
}

function changed(ctx: BudgetsContext, tx: WriteTx, row: BudgetRow, p: Principal): number {
  ctx.emit(tx, 'budget.changed', p, { budgetId: row.id, scope: row.scope });
  return ctx.touch(tx, row.id);
}

async function ticketFor(
  ctx: BudgetsContext,
  key: string,
  op: 'insert' | 'update' | 'delete',
): Promise<CoveredTicket | null> {
  if (!ctx.vault.unlocked()) return null;
  try {
    return await ctx.covered.prepare([{ table: BUDGETS_TABLE, key, op }]);
  } catch (error) {
    if (isKodaError(error) && error.code === 'vault.locked') return null;
    throw error;
  }
}

export async function setBudget(
  ctx: BudgetsContext,
  input: SetBudgetInput,
  p: Principal,
): Promise<{ row: BudgetRow; changeSeq: number }> {
  validate(input);
  const existing = ctx.store.own(input.scope, input.agentId ?? null);
  const next = target(ctx, input, existing);
  const ticket = await ticketFor(ctx, next.id, existing ? 'update' : 'insert');
  if (ticket) {
    const changeSeq = ctx.db.write((tx) => {
      upsert(ctx, tx, next, ticket.sign(BUDGETS_TABLE, next.id, coveredValues(next), tx));
      ctx.narrowings.clear(tx, BUDGETS_TABLE, next.id);
      return changed(ctx, tx, next, p);
    });
    return { row: next, changeSeq };
  }
  const narrowing = existing ? narrowingOnly(existing, next) : null;
  if (!existing || !narrowing) throw new KodaError('vault.locked');
  const changeSeq = ctx.db.write((tx) => {
    for (const [col, value] of Object.entries(narrowing)) {
      ctx.narrowings.add(tx, {
        tbl: BUDGETS_TABLE,
        rowKey: existing.id,
        col,
        value,
        at: ctx.clock.now(),
        by: p,
      });
    }
    return changed(ctx, tx, next, p);
  });
  return { row: ctx.store.get(existing.id) ?? next, changeSeq };
}

export async function removeBudget(
  ctx: BudgetsContext,
  budgetId: string,
  p: Principal,
): Promise<number> {
  const row = ctx.store.get(budgetId);
  if (!row) throw new KodaError('budget.not_found', { params: { id: budgetId } });
  if (row.agentId === null) throw new KodaError('budget.seeded', { params: { id: budgetId } });
  const ticket = await ticketFor(ctx, budgetId, 'delete');
  if (!ticket) throw new KodaError('vault.locked');
  return ctx.db.write((tx) => {
    ticket.apply?.(tx);
    tx.conn.prepare('delete from budgets where id = ?').run(budgetId);
    ctx.narrowings.clear(tx, BUDGETS_TABLE, budgetId);
    return changed(ctx, tx, row, p);
  });
}

/**
 * L09 §3.2 and L10 §5.3. A covered insert needs its final key before the synchronous
 * transaction. Re-read the effective limits inside that transaction. With a locked vault
 * M returns only the narrower of stored and default, including any pending narrowing.
 */
export async function copyAgentDay(ctx: BudgetsContext, from: string, companion?: CompanionWrite) {
  const sourceId = ctx.store.own('agent-day', from)?.id;
  const id = sourceId ? ctx.ids.next('bud') : null;
  const rows = [...(companion?.changes ?? [])];
  if (id) rows.push({ table: BUDGETS_TABLE, key: id, op: 'insert' });
  const ticket = rows.length && ctx.vault.unlocked() ? await ctx.covered.prepare(rows) : null;
  return (to: string, tx: WriteTx): string | null => {
    const source = ctx.store.own('agent-day', from);
    if (source?.id !== sourceId) throw new KodaError('db.conflict');
    companion?.apply(tx, ticket);
    if (!source || !id) return null;
    if (ctx.vault.unlocked() !== Boolean(ticket) || ctx.store.get(id))
      throw new KodaError('db.conflict');
    const copy: BudgetRow = { ...source, id, agentId: to };
    const mac = ticket ? ticket.sign(BUDGETS_TABLE, id, coveredValues(copy), tx) : 'unsigned';
    upsert(ctx, tx, copy, mac);
    return id;
  };
}

/** `extend` on a `budget` approval: the run limit (and token limit) again (§5.13 "Effects"). */
export function extendRun(
  ctx: BudgetsContext,
  run: { rootRunId: string; agentId: string },
  tx: WriteTx,
): void {
  const row = ctx.store.effective('run', run.agentId);
  if (!row) return;
  const { limitMicroUsd: extraMicroUsd, limitTokens } = row;
  addExtension(tx, run.rootRunId, { extraMicroUsd, extraTokens: limitTokens ?? 0 });
}

export function addExtension(
  tx: WriteTx,
  rootRunId: string,
  { extraMicroUsd, extraTokens }: { extraMicroUsd: number; extraTokens: number },
): void {
  tx.conn
    .prepare(
      `insert into run_budget_extensions (run_id, extra_micro_usd, extra_tokens) values (?, ?, ?)
       on conflict (run_id) do update set
         extra_micro_usd = extra_micro_usd + excluded.extra_micro_usd,
         extra_tokens = extra_tokens + excluded.extra_tokens`,
    )
    .run(rootRunId, extraMicroUsd, extraTokens);
}
