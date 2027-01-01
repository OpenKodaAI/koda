import { AUTOMATION_LIMITS } from '@koda/contracts/entities/automations';
import type { KodaErrorCode } from '@koda/contracts/errors';
import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { baseOf, type AutomationsCtx } from './context';
import { columnsOf, type Definition, type DraftInput, type PatchInput } from './draft';
import { enable, fromNow, unconfirmed } from './enable';
import type { AgentAuthor } from './ports';
import {
  forgetLocalTimes,
  insertRow,
  patchAutomation,
  requireAutomation,
  type AutomationRow,
} from './rows';

/** The two writes of a definition, by a person or by an agent (L18 §3.2, §5.15). */

export type Owner = AutomationRow['owner_kind'];

/** Who writes. `agent` is set for a tool call of a run and never for a client. */
export interface By {
  principal: Principal;
  agent?: AgentAuthor | undefined;
}

export function announce(
  ctx: AutomationsCtx,
  tx: WriteTx,
  automation: AutomationRow,
  name: 'automation.created' | 'automation.updated',
  { principal, agent }: By,
): void {
  ctx.emit(tx, name, principal, {
    ...baseOf(automation),
    // Who made this change. Who wrote the text is in the row.
    ...(agent
      ? { author: 'agent' as const, authorRunId: agent.runId as `run_${string}` }
      : { author: 'user' as const }),
  });
  ctx.touch(tx, automation.id);
  tx.afterCommit(ctx.reschedule);
}

/** `agentId`: of a routine. An automation counts against the workspace. */
export function assertRoom(tx: WriteTx, owner: Owner, agentId: string | null | undefined): void {
  const [where, limit, value] =
    owner === 'workspace'
      ? (["owner_kind = 'workspace' and ? is null", AUTOMATION_LIMITS.automations, null] as const)
      : ([
          "owner_kind = 'agent' and agent_id = ?",
          AUTOMATION_LIMITS.routinesPerAgent,
          agentId,
        ] as const);
  const count = tx.conn
    .prepare(`select count(*) from automations where ${where}`)
    .pluck()
    .get(value ?? null) as number;
  if (count >= limit) throw new KodaError('automation.limit_reached', { params: { limit } });
}

const authored = (row: AutomationRow | null, agent: AgentAuthor): Definition => {
  const { modeCap, chainDepth } = agent.provenance(
    row?.author_kind === 'agent'
      ? { modeCap: row.origin_mode_cap, chainDepth: row.chain_depth }
      : null,
  );
  return {
    author_kind: 'agent',
    author_run_id: agent.runId,
    origin_mode_cap: modeCap,
    chain_depth: chainDepth,
  };
};

export function insert(
  ctx: AutomationsCtx,
  tx: WriteTx,
  owner: Owner,
  draft: DraftInput,
  { id, webhook = {}, ...by }: By & { id: string; webhook?: Definition },
): AutomationRow {
  assertRoom(tx, owner, draft.agentId);
  const columns = columnsOf(ctx, owner, draft);
  const now = ctx.clock.now();
  const { kind } = draft.trigger;
  // Strangers can reach it, so a person reads what an agent wrote before it listens (R58).
  const waits = by.agent !== undefined && kind !== 'schedule';
  const on = draft.enabled !== false && !waits;
  insertRow(tx.conn, 'automations', {
    id,
    owner_kind: owner,
    ...columns,
    ...webhook,
    ...(by.agent ? authored(null, by.agent) : {}),
    enabled: on ? 1 : 0,
    paused_reason: on ? null : waits ? 'needs-confirmation' : 'user',
    ...fromNow({ trigger_kind: kind, cron: null, tz: null, ...columns, created_at: now }, now),
    ...(on ? {} : { next_run_at: null }),
    created_at: now,
    updated_at: now,
  });
  const row = requireAutomation(tx.conn, id);
  announce(ctx, tx, row, 'automation.created', by);
  return row;
}

/**
 * Whether this edit makes the text the person's own. A new prompt saved at this computer does,
 * because the editor shows the whole of it. A trigger that strangers can reach needs the explicit
 * answer to its warning (R4321).
 */
export function confirms(row: AutomationRow, patch: PatchInput, principal: Principal): boolean {
  if (row.author_kind !== 'agent' || principal !== 'local-desktop') return false;
  if (patch.confirmAuthor !== undefined) return patch.confirmAuthor;
  const kind = patch.trigger?.kind ?? row.trigger_kind;
  return kind === 'schedule' && patch.prompt !== undefined && patch.prompt !== row.prompt;
}

/** What a run never reads: changing it is no new instruction. */
const LABELS: ReadonlySet<string> = new Set(['name', 'description', 'trigger_label']);
const rewrites = (before: AutomationRow, columns: Definition) =>
  Object.entries(columns).some(
    ([column, value]) => !LABELS.has(column) && before[column as keyof AutomationRow] !== value,
  );

const USER_AUTHOR = {
  author_kind: 'user',
  author_run_id: null,
  origin_mode_cap: null,
  chain_depth: 0,
} as const satisfies Definition;

/** Pauses that a confirmation cannot answer. */
const STRONGER: ReadonlySet<string | null> = new Set(['agent-archived', 'agent-missing']);

/** The error, when the edit was saved and only turning it on was refused. */
export function edit(
  ctx: AutomationsCtx,
  tx: WriteTx,
  id: string,
  patch: PatchInput,
  { webhook = {}, ...by }: By & { webhook?: Definition },
): KodaErrorCode | null {
  const { principal, agent } = by;
  const before = requireAutomation(tx.conn, id);
  const columns = { ...columnsOf(ctx, before.owner_kind, patch, before), ...webhook };
  const now = ctx.clock.now();
  const after = { ...before, ...columns };
  const moved =
    after.cron !== before.cron ||
    after.tz !== before.tz ||
    after.trigger_kind !== before.trigger_kind;
  const leaves = before.trigger_kind === 'webhook' && after.trigger_kind !== 'webhook';
  if (leaves) ctx.secrets.remove(tx, id, principal);
  // A conversation belongs to the agent that answers in it and works on one host (L24b §5.5).
  const moves = after.agent_id !== before.agent_id || after.host_id !== before.host_id;
  if (moves) ctx.engine.releaseThreads(tx, id);
  const confirmed = confirms(before, patch, principal);
  const rewritten = agent !== undefined && rewrites(before, columns);
  if (moved) forgetLocalTimes(tx.conn, id);
  patchAutomation(tx.conn, id, {
    ...columns,
    ...(leaves ? { webhook_token: null, webhook_secret_ref: null } : {}),
    ...(moved ? fromNow(after, now) : {}),
    ...(moved && before.enabled === 0 ? { next_run_at: null } : {}),
    ...(patch.precheck === undefined ? {} : { last_fingerprint: null }),
    ...(moves ? { run_conversation_id: null } : {}),
    ...(patch.resetHandoff || confirmed ? { handoff_after: now } : {}),
    ...(confirmed ? USER_AUTHOR : {}),
    ...(agent && rewritten ? authored(before, agent) : {}),
    // Off in the same statement: such a routine may have no address yet.
    ...(rewritten && after.trigger_kind !== 'schedule' ? { enabled: 0 } : {}),
    rev: before.rev + 1,
    updated_at: now,
  });
  const row = requireAutomation(tx.conn, id);
  const refused =
    confirmed && row.paused_reason === 'needs-confirmation'
      ? enable(ctx, tx, row, principal)
      : null;
  if (unconfirmed(row) && (row.enabled === 1 || (rewritten && !STRONGER.has(row.paused_reason))))
    ctx.pause(tx, row, 'needs-confirmation', principal);
  announce(ctx, tx, requireAutomation(tx.conn, id), 'automation.updated', by);
  return refused;
}
