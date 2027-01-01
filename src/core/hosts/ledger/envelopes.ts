import type { BudgetBasis } from '@koda/contracts/entities/guardrails';
import * as z from 'zod';
import type { Db } from '../../db';
import { HeldEnvelopeSchema, heldIn } from './held';

/**
 * What the hosts that run on their own may still spend (L24b §5.33.7). They count alone, so until
 * the day or the month is over this desktop counts the rest of what they were told as gone. A host
 * that was told of less, or to stop, and did not hear it yet still has what it had.
 */

const HOSTS = `select h.id, h.autonomy_envelope_pct as pct, s.autonomy_sent as sent from hosts h
    join host_sync s on s.host_id = h.id
  where h.kind <> 'local' and h.abandoned_at is null and s.autonomy_sent is not null
    and (@hostId is null or h.id = @hostId)
    and exists (select 1 from host_installs i left join automations a on a.id = i.automation_id
      where i.host_id = h.id and i.removed_at is null and (@agentId is null or a.agent_id = @agentId
        or exists (select 1 from json_each(i.facts_json, '$.agentIds') f where f.value = @agentId)))`;
const SPENT = `select coalesce(sum(u.billed_micro), 0) as billed,
    coalesce(sum(u.equivalent_micro), 0) as equivalent
  from usage_events u join host_runs h on h.run_id = u.root_run_id
  where h.host_id = @hostId and h.kind = 'autonomous' and u.at >= @since
    and (@agentId is null or u.agent_id = @agentId)`;
const Sent = z.object({ envelope: HeldEnvelopeSchema.optional().catch(undefined) });

/** The share of one budget. An amount that exists is never sent as "no limit". */
export const shareOf = (microUsd: number, pct: number) =>
  Math.max(1, Math.floor((microUsd * pct) / 100));

export interface PeriodBudget {
  agentId?: string;
  limitMicroUsd: number;
  /** When its day or month began. */
  since: number;
  basis?: BudgetBasis;
}
interface HostRowOf {
  id: string;
  pct: number;
  sent: string;
}

export function createEnvelopeBook(db: Pick<Db, 'conn'>) {
  const hosts = db.conn.prepare<[{ agentId: string | null; hostId: string | null }], HostRowOf>(
    HOSTS,
  );
  const spent = db.conn.prepare<
    [{ hostId: string; since: number; agentId: string | null }],
    { billed: number; equivalent: number }
  >(SPENT);

  /** What the runs that the host began by itself have cost, as far as it told. */
  function used(hostId: string, { agentId, since, basis }: PeriodBudget): number {
    const sum = spent.get({ hostId, since, agentId: agentId ?? null });
    if (!sum) return 0;
    return basis === 'equivalent' ? sum.billed + sum.equivalent : sum.billed;
  }

  function restOf({ id, pct, sent }: HostRowOf, budget: PeriodBudget): number {
    const { agentId, since, limitMicroUsd } = budget;
    const { envelope } = Sent.parse(JSON.parse(sent));
    const held = envelope && heldIn(envelope, agentId === undefined ? 'month' : { agentId }, since);
    // It was told before amounts were kept here, or before there was this budget.
    return Math.max(0, (held ?? shareOf(limitMicroUsd, pct)) - used(id, budget));
  }

  return {
    used,
    /** What the hosts may still spend of it. One host only, when it is named. */
    rest: (budget: PeriodBudget, hostId?: string): number =>
      hosts
        .all({ agentId: budget.agentId ?? null, hostId: hostId ?? null })
        .reduce((sum, host) => sum + restOf(host, budget), 0),
  };
}
export type EnvelopeBook = ReturnType<typeof createEnvelopeBook>;

export function createEnvelopeSpend(db: Pick<Db, 'conn'>): (budget: PeriodBudget) => number {
  const book = createEnvelopeBook(db);
  return (budget) => book.rest(budget);
}
