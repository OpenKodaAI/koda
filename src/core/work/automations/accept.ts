import type { SkipReason } from '@koda/contracts/entities/automation-runs';
import type { KodaErrorCode } from '@koda/contracts/errors';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import type { AutomationsCtx } from './context';
import { insertRow, OPEN_SQL, type AutomationRow, type Conn, type RunRow } from './rows';

/**
 * From a trigger to a row of `automation_runs` (L18 §4.2, §5.10). The row is the lock of what fired:
 * its unique keys make a repeat a duplicate, whoever repeats it.
 */

const HOUR = 3_600_000;
/** Runs that wait behind the active one (overlap `queue`). */
export const QUEUE_DEPTH = 3;
const HISTORY = { workspace: 1_000, agent: 50 } as const;

export interface Trigger {
  cause: RunRow['cause'];
  id?: string;
  scheduledAt?: number;
  local?: string | null;
  /** `trigger_ref`: a delivery id, an event key or the caller of a manual run. */
  ref?: string;
  /** `occurrence_key`: what fired it, equal on this computer and on a host. */
  key?: string;
  payloadBlob?: string;
  chainDepth?: number;
}

export type Accepted =
  | { status: 'queued'; runId: string }
  | { status: 'skipped'; reason: SkipReason }
  | { status: 'duplicate' }
  /** The automation cannot run at all, and is paused now. */
  | { status: 'refused' };

type Obstacle = { reason: SkipReason; code: KodaErrorCode };

/** Runs that count against the hourly limits: those that did or will do work. */
const COUNTED = `created_at >= ? and (status != 'skipped' or started_at is not null)`;

function overRate(ctx: AutomationsCtx, conn: Conn, automation: AutomationRow): boolean {
  const from = Math.floor(ctx.clock.now() / HOUR) * HOUR;
  const own = conn
    .prepare(`select count(*) from automation_runs where automation_id = ? and ${COUNTED}`)
    .pluck()
    .get(automation.id, from) as number;
  if (own >= automation.max_runs_per_hour) return true;
  const all = conn
    .prepare(`select count(*) from automation_runs where ${COUNTED}`)
    .pluck()
    .get(from) as number;
  return all >= ctx.settings.maxRunsPerHour();
}

function overlaps(conn: Conn, automation: AutomationRow, cause: Trigger['cause']): boolean {
  if (cause === 'catch-up') return false;
  const open = conn
    .prepare(
      `select status, cause from automation_runs where automation_id = ? and status in ${OPEN_SQL}`,
    )
    .all(automation.id) as Pick<RunRow, 'status' | 'cause'>[];
  if (cause === 'manual' || cause === 'test' || automation.overlap === 'skip')
    return open.length > 0;
  const waiting = open.filter((run) => run.status === 'queued' && run.cause !== 'catch-up');
  return waiting.length >= QUEUE_DEPTH;
}

function obstacle(
  ctx: AutomationsCtx,
  conn: Conn,
  automation: AutomationRow,
  cause: Trigger['cause'],
): Obstacle | null {
  if (ctx.killSwitch.isEngaged()) return { reason: 'kill-switch', code: 'guardrail.killed' };
  const agent = automation.agent_id === null ? undefined : ctx.agents.get(automation.agent_id);
  if (agent?.state === 'paused')
    return { reason: 'agent-paused', code: 'automation.disabled_agent' };
  if (overlaps(conn, automation, cause))
    return { reason: 'overlap', code: 'automation.already_running' };
  if (overRate(ctx, conn, automation))
    return { reason: 'rate-limit', code: 'automation.rate_limited' };
  return null;
}

/** The cause that keeps the automation from running for as long as nobody changes it. */
function lost(ctx: AutomationsCtx, automation: AutomationRow) {
  const agent = automation.agent_id === null ? undefined : ctx.agents.get(automation.agent_id);
  if (!agent) return { pause: 'agent-missing', code: 'automation.agent_missing' } as const;
  if (agent.state === 'archived')
    return { pause: 'agent-archived', code: 'agent.archived' } as const;
  return null;
}

/** Skips of one hour, or of one absence, share a row (§5.2, §5.10). */
export function recordSkips(
  ctx: AutomationsCtx,
  tx: WriteTx,
  automation: AutomationRow,
  skips: {
    reason: SkipReason;
    cause: Trigger['cause'];
    ref: string;
    from: number;
    to: number;
    count: number;
  },
): void {
  const now = ctx.clock.now();
  const { reason, cause, ref, from, to, count } = skips;
  const id = ctx.ids.next('arn');
  const added = insertRow(tx.conn, 'automation_runs', {
    id,
    automation_id: automation.id,
    cause,
    trigger_ref: ref,
    status: 'skipped',
    skip_reason: reason,
    missed_from: from,
    missed_to: to,
    missed_count: count,
    created_at: now,
    ended_at: now,
  });
  if (added > 0) ctx.runEvent(tx, automation, id, { kind: 'skipped', reason });
  else if (reason !== 'missed')
    tx.conn
      .prepare(
        `update automation_runs set missed_count = missed_count + ?, missed_to = ?
          where automation_id = ? and trigger_ref = ?`,
      )
      .run(count, to, automation.id, ref);
  ctx.touch(tx, automation.id);
}

export function prune(ctx: AutomationsCtx, tx: WriteTx, automation: AutomationRow): void {
  // A host keeps what its desktop has not seen yet.
  const unseen = ctx.elsewhere?.unseen?.(automation.id) ?? 0;
  const kept = Math.max(HISTORY[automation.owner_kind], unseen);
  const old = tx.conn
    .prepare(
      `select id, payload_blob from automation_runs
        where automation_id = ? and status not in ${OPEN_SQL}
        order by created_at desc, rowid desc limit -1 offset ?`,
    )
    .all(automation.id, kept) as Pick<RunRow, 'id' | 'payload_blob'>[];
  const drop = tx.conn.prepare('delete from automation_runs where id = ?');
  for (const run of old) {
    if (run.payload_blob !== null) ctx.payloads.drop(tx, run.payload_blob, run.id);
    drop.run(run.id);
  }
}

/** Refuses with an error instead of a row: for a person who waits for the answer. */
export function assertRunnable(
  ctx: AutomationsCtx,
  conn: Conn,
  automation: AutomationRow,
  cause: 'manual' | 'test',
): void {
  const code = lost(ctx, automation)?.code ?? obstacle(ctx, conn, automation, cause)?.code;
  if (code) throw new KodaError(code);
}

export function accept(
  ctx: AutomationsCtx,
  tx: WriteTx,
  automation: AutomationRow,
  trigger: Trigger,
): Accepted {
  const now = ctx.clock.now();
  const gone = lost(ctx, automation);
  if (gone) {
    ctx.pause(tx, automation, gone.pause);
    return { status: 'refused' };
  }
  const { cause, ref } = trigger;
  const blocked = obstacle(ctx, tx.conn, automation, cause);
  const outside = cause === 'webhook' || cause === 'event';
  if (blocked?.reason === 'rate-limit' || (blocked?.reason === 'kill-switch' && outside)) {
    const hour = Math.floor(now / HOUR) * HOUR;
    const { reason } = blocked;
    recordSkips(ctx, tx, automation, {
      reason,
      cause,
      ref: `${reason}:${hour}`,
      from: trigger.scheduledAt ?? now,
      to: trigger.scheduledAt ?? now,
      count: 1,
    });
    return { status: 'skipped', reason };
  }
  const id = trigger.id ?? ctx.ids.next('arn');
  const added = insertRow(tx.conn, 'automation_runs', {
    id,
    automation_id: automation.id,
    cause,
    scheduled_at: trigger.scheduledAt ?? null,
    local_occurrence: trigger.local ?? null,
    trigger_ref: ref ?? null,
    occurrence_key: trigger.key ?? null,
    payload_blob: blocked ? null : (trigger.payloadBlob ?? null),
    chain_depth: trigger.chainDepth ?? automation.chain_depth,
    status: blocked ? 'skipped' : 'queued',
    skip_reason: blocked?.reason ?? null,
    created_at: now,
    ended_at: blocked ? now : null,
  });
  if (added === 0) return { status: 'duplicate' };
  prune(ctx, tx, automation);
  ctx.touch(tx, automation.id);
  if (blocked) {
    ctx.runEvent(tx, automation, id, { kind: 'skipped', reason: blocked.reason });
    return { status: 'skipped', reason: blocked.reason };
  }
  tx.afterCommit(() => ctx.dispatch(automation.id));
  return { status: 'queued', runId: id };
}
