import type { HoldReason, RunState } from '@koda/contracts/entities/session';
import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';
import { invalidateProject } from '../project-activity';
import type { EngineCtx } from '../runs/context';
import { TERMINAL, type RunRow } from '../runs/rows';
import { domainEventOf, runPayload } from '../runs/transitions';

export interface MirroredMove {
  to: RunState;
  from?: RunState | undefined;
  holdReason?: HoldReason | null | undefined;
  holdUntil?: number | null | undefined;
  errorCode?: string | undefined;
  errorParams?: Record<string, string | number> | undefined;
  autoResume?: boolean;
  /** When it happened, by the clock of the Core that did it. */
  at: number;
  principal: Principal;
  /** Of a move that the log of the host reported. */
  origin?: `host:${string}`;
}

/**
 * Moves a run of a mirror (L06 §5.17). The table of L06 §4.1 does not apply: the host has decided,
 * or the run never got there. The log is the host's, so nothing is written to it here. A run that
 * is over stays over (L24b §4.6 rule 4).
 */
export function moveMirrored(ctx: EngineCtx, tx: WriteTx, row: RunRow, move: MirroredMove) {
  if (TERMINAL.has(row.status)) return false;
  const terminal = TERMINAL.has(move.to);
  const held = move.to === 'held';
  const from = move.from ?? row.status;
  tx.conn
    .prepare(
      `update runs set status = @to, hold_reason = @holdReason, hold_until = @holdUntil,
         resume_to = null, pause_requested = 0, error_code = @errorCode, error_params = @errorParams,
         started_at = case when @to = 'running' then coalesce(started_at, @at) else started_at end,
         ended_at = case when @terminal then @at end,
         interrupted_at = case @to when 'interrupted' then @at when 'running' then null else interrupted_at end,
         held_since = case when @to = 'held'
           then coalesce(case when status = 'held' then held_since end, @at) end,
         updated_at = @at
       where id = @id`,
    )
    .run({
      id: row.id,
      to: move.to,
      at: move.at,
      terminal: terminal ? 1 : 0,
      holdReason: held ? (move.holdReason ?? null) : null,
      holdUntil: held ? (move.holdUntil ?? null) : null,
      errorCode: move.errorCode ?? null,
      errorParams: move.errorParams ? JSON.stringify(move.errorParams) : null,
    });
  const target = { state: move.to, ...(held ? { holdReason: move.holdReason ?? null } : {}) };
  const name = domainEventOf(from, target);
  if (name) {
    const facts = move.errorCode ? { errorCode: move.errorCode } : {};
    const payload = runPayload(tx, { ...row, status: from }, target, facts, !!move.autoResume);
    ctx.record(tx, name, payload, move.principal, { kind: 'run', id: row.id }, move.origin);
  }
  invalidateProject(ctx.feed, tx, row.conversation_id);
  ctx.touch(tx, row.conversation_id, row.agent_id);
  if (move.to !== row.status) ctx.channels()?.moved(tx, row, move.to);
  if (terminal) ctx.mirrorComputer?.finished(tx, row.id, move.at);
  if (terminal) tx.afterCommit(() => ctx.onFinished?.(row.id));
  return true;
}
