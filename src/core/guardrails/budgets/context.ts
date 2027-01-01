import { parseEventPayload } from '@koda/contracts/events';
import type { Principal } from '@koda/contracts/principal';
import type { ChangeFeed, Db, EventStore, JsonValue, WriteTx } from '../../db';
import { KodaError, type Clock, type IdGenerator, type Logger } from '../../kernel';
import {
  createNarrowings,
  type CoveredWrites,
  type Narrowings,
  type VaultGate,
} from '../kill-switch/covered';
import type { CallCost, Spend, SpendQuery, SpendTotals, Zone } from './ports';
import type { CapsOf } from './given';
import { localDay, localMonth } from './periods';
import { createBudgetStore, type BudgetRow, type BudgetStore } from './store';

export interface BudgetsDeps {
  db: Db;
  feed: ChangeFeed;
  events: EventStore;
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
  covered: CoveredWrites;
  vault: VaultGate;
  cost: CallCost;
  /** L's `Spend`; absent until it lands, when spend reads as unknown (`null`, L00 rule 12). */
  spend: Spend | undefined;
  zone: Zone;
  /** On a host: the amounts that came with a run (`given.ts`). */
  capsOf?: CapsOf;
  /**
   * What the runs on hosts may still spend of a budget (§5.13 "Host runs"), without the tree of
   * the run that asks. It counts in every check and in no figure that a person sees.
   */
  committed?: (subject: {
    agentId?: string;
    exceptRoot?: string;
    /** The budget that asks. A host that runs on its own may spend a share of it. */
    limitMicroUsd: number;
    basis: BudgetRow['basis'];
    /** `YYYY-MM-DD` or `YYYY-MM`, in `zone`. */
    period: string;
    zone: string;
  }) => number;
  /**
   * M's verified read of a stored `budgets` row (L03 §5.14, adv-m3 tools #2): MAC and version, else
   * the narrower of found, default and the last verified value. Absent in tests without a row MAC.
   */
  verified?: (id: string) => Record<string, unknown> | null | undefined;
  /** M's budgets deleted after the load, at their last verified values (round 2 N9). */
  missing?: () => readonly Record<string, unknown>[];
}

type BudgetEvent = 'budget.warned' | 'budget.exceeded' | 'budget.changed';

export interface BudgetsContext extends BudgetsDeps {
  store: BudgetStore;
  narrowings: Narrowings;
  emit(
    tx: WriteTx,
    name: BudgetEvent,
    principal: Principal,
    payload: Record<string, unknown>,
  ): void;
  touch(tx: WriteTx, budgetId: string | readonly string[]): number;
  /** What a budget row counts for a run or agent now (`null` when `Spend` is absent). */
  totals(row: BudgetRow, subject: { rootRunId?: string; agentId?: string }): SpendTotals | null;
  /** `totals` with what is promised to hosts, for a check before money is spent. */
  promised(row: BudgetRow, subject: { rootRunId?: string; agentId?: string }): SpendTotals | null;
  extension(rootRunId: string): { extraMicroUsd: number; extraTokens: number };
}

export function createBudgetsContext(deps: BudgetsDeps): BudgetsContext {
  const narrowings = createNarrowings(deps.db);
  const extStmt = deps.db.conn.prepare(
    'select extra_micro_usd, extra_tokens from run_budget_extensions where run_id = ?',
  );
  const query = (
    row: BudgetRow,
    subject: { rootRunId?: string; agentId?: string },
  ): SpendQuery | null => {
    const now = deps.clock.now();
    const zone = deps.zone.zone();
    switch (row.scope) {
      case 'run':
        return subject.rootRunId ? { scope: 'run', rootRunId: subject.rootRunId } : null;
      case 'agent-day': {
        const agentId = row.agentId ?? subject.agentId;
        return agentId ? { scope: 'agent-day', agentId, day: localDay(now, zone), zone } : null;
      }
      case 'workspace-month':
        return { scope: 'workspace-month', month: localMonth(now, zone), zone };
    }
  };
  const totals: BudgetsContext['totals'] = (row, subject) => {
    const q = query(row, subject);
    return q && deps.spend ? deps.spend.spend(q) : null;
  };
  return {
    ...deps,
    totals,
    promised(row, subject) {
      const found = totals(row, subject);
      if (!found || row.scope === 'run' || !deps.committed) return found;
      const agentId = row.scope === 'agent-day' ? (row.agentId ?? subject.agentId) : undefined;
      const zone = deps.zone.zone();
      const day = localDay(deps.clock.now(), zone);
      const more = deps.committed({
        ...{ limitMicroUsd: row.limitMicroUsd, basis: row.basis, zone },
        period: row.scope === 'agent-day' ? day : day.slice(0, 7),
        ...(agentId === undefined ? {} : { agentId }),
        ...(subject.rootRunId === undefined ? {} : { exceptRoot: subject.rootRunId }),
      });
      return { ...found, billedMicro: found.billedMicro + more };
    },
    store: createBudgetStore(deps.db, narrowings, deps.verified, deps.missing),
    narrowings,
    emit(tx, name, principal, payload) {
      const parsed = parseEventPayload(name, payload);
      if (!parsed.success) {
        throw new KodaError('core.internal', { detail: `invalid ${name} payload` });
      }
      deps.events.append(tx, {
        name,
        principal,
        payload: parsed.data as Record<string, JsonValue>,
        entityKind: 'budget',
        entityId: String(payload.budgetId),
      });
    },
    touch(tx, budgetId) {
      const ids = typeof budgetId === 'string' ? [budgetId] : budgetId;
      return deps.feed.append(tx, [
        ...ids.map((entityId) => ({ topic: 'guardrails', entityId, op: 'upsert' as const })),
        { topic: 'usage', entityId: null, op: 'invalidate' },
      ]);
    },
    extension(rootRunId) {
      const row = extStmt.get(rootRunId) as
        { extra_micro_usd: number; extra_tokens: number } | undefined;
      return { extraMicroUsd: row?.extra_micro_usd ?? 0, extraTokens: row?.extra_tokens ?? 0 };
    },
  };
}
