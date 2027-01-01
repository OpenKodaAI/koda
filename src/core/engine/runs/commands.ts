import type { Principal } from '@koda/contracts/principal';
import type { RunView } from '@koda/contracts/entities/session';
import { principalKind } from '@koda/contracts/principal';
import { KodaError } from '../../kernel';
import type { WriteTx } from '../../db';
import type { PermissionMode } from '@koda/contracts/entities/common';
import { inputDirective } from '../queue/directive';
import { capForPrincipal } from '../queue/check-run';
import { headRun } from '../queue/enqueue';
import { moveAhead } from '../queue/order';
import { stopOnHost } from '../mirror/commands';
import { readMirror } from '../mirror/rows';
import { activeSession } from '../sessions/sessions';
import type { EngineCtx } from './context';
import type { RunTransitions } from './ports';
import {
  NON_TERMINAL_SQL,
  TERMINAL,
  hasOpenRequest,
  hasUnknownStep,
  requireRun,
  toRunView,
  type RunRow,
} from './rows';

/**
 * Run commands of L06 §3.2: stop (with the run's descendants, §5.5, criterion 44), pause, resume,
 * promote (§5.3 rule 7), remove a queued run, and `queue.continue` (§5.3 rule 4). A stop by a
 * person (`local-desktop`, `device:*`) stores `run.user_stopped` on the run it names; runs stopped
 * because their parent stopped carry no code (criterion 55).
 */

export interface Committed<T> {
  value: T;
  changeSeq: number;
}

const PERSON: ReadonlySet<string> = new Set(['local-desktop', 'device']);
/** Head states a steer joins (rows 15, 16, 16a). */
const STEERABLE: ReadonlySet<string> = new Set(['running', 'waiting_approval', 'waiting_input']);

/** Non-terminal runs under `runId` (itself first, then children breadth-first). */
function tree(tx: Pick<WriteTx, 'conn'>, runId: string): string[] {
  return tx.conn
    .prepare(
      `with recursive t(id, depth) as (
         select id, 0 from runs where id = ?
         union all
         select r.id, t.depth + 1 from runs r join t on r.parent_run_id = t.id)
       select t.id from t join runs r on r.id = t.id
        where r.status in ${NON_TERMINAL_SQL} order by t.depth desc`,
    )
    .pluck()
    .all(runId) as string[];
}

export interface RunCommandsDeps {
  ctx: EngineCtx;
  transitions: RunTransitions;
  /** Completes the run's streaming messages (`stopped`). */
  completeRun(runId: string, status: 'stopped' | 'failed', tx: WriteTx): void;
}

export function createRunCommands({ ctx, transitions, completeRun }: RunCommandsDeps) {
  const view = (tx: Pick<WriteTx, 'conn'>, id: string): RunView =>
    toRunView(tx, requireRun(tx, id));

  const stopTree = (tx: WriteTx, runId: string, principal: Principal) => {
    const ids = tree(tx, runId);
    const person = PERSON.has(principalKind(principal));
    ctx.channels()?.stopping(tx, runId);
    for (const id of ids) {
      const by = {
        principal: id === runId ? principal : ('system' as const),
        ...(id === runId && person ? { errorCode: 'run.user_stopped' } : {}),
      };
      if (stopOnHost(ctx, tx, id, by)) continue;
      completeRun(id, 'stopped', tx);
      transitions.apply(
        id,
        'stop',
        by.principal,
        by.errorCode ? { errorCode: by.errorCode } : {},
        tx,
      );
      tx.afterCommit(() => ctx.driver()?.abort(id, 'stop'));
    }
  };

  /** Rule 7's steer: the head's id when the queued run joined it (rows 15, 16, 16a), else null. */
  const steerInto = (tx: WriteTx, row: RunRow, principal: Principal): string | null => {
    const head = headRun(tx, row.session_id);
    if (!head || head.id === row.id || !STEERABLE.has(head.status) || !row.input_message_id) {
      return null;
    }
    if (
      inputDirective(tx, row.session_id, row.input_message_id)?.kind === 'plan' ||
      tx.conn
        .prepare(
          "select 1 from session_events where run_id=? and type='run.queued' and payload->'$.directive' is not null",
        )
        .get(row.id)
    )
      return null;
    const runtime = requireRun(tx, head.id).runtime;
    const mode = head.permission_mode as PermissionMode;
    if (
      (runtime !== 'native' && !ctx.cli?.canSteer(head.id)) ||
      capForPrincipal(mode, principal) !== mode
    )
      return null;
    transitions.apply(
      head.id,
      'steer',
      principal,
      { steerMayJoin: true, unknownPending: hasUnknownStep(tx, head.id) },
      tx,
    );
    ctx.log.append(tx, row.session_id, {
      type: 'run.steered',
      principal,
      runId: head.id,
      messageId: row.input_message_id,
      payload: { runId: head.id, messageId: row.input_message_id },
    });
    transitions.apply(row.id, 'stop', 'system', {}, tx);
    ctx.touch(tx, row.conversation_id, row.agent_id);
    return head.id;
  };

  return {
    stop(
      input: { runId: string } | { conversationId: string },
      principal: Principal,
      outer?: WriteTx,
    ) {
      return ctx.inTx(outer, (tx): Committed<{ ok: true }> => {
        let runId: string | undefined;
        // In a channel the button stops everything the message set off (L19 §4.2).
        if (
          'conversationId' in input &&
          ctx.channels()?.stopConversation(tx, input.conversationId, principal)
        )
          return { value: { ok: true }, changeSeq: ctx.feed.head() };
        if ('runId' in input) {
          const row = requireRun(tx, input.runId);
          if (!TERMINAL.has(row.status)) runId = row.id;
        } else {
          const session = activeSession(tx, input.conversationId);
          runId = session
            ? (tx.conn
                .prepare(
                  `select id from runs where session_id = ? and status in ${NON_TERMINAL_SQL}
                    order by queue_ord limit 1`,
                )
                .pluck()
                .get(session.id) as string | undefined)
            : undefined;
        }
        if (runId) stopTree(tx, runId, principal);
        return { value: { ok: true }, changeSeq: ctx.feed.head() };
      });
    },

    pause(runId: string, principal: Principal): Committed<RunView> {
      return ctx.db.write((tx) => {
        transitions.apply(runId, 'pause', principal, {}, tx);
        return { value: view(tx, runId), changeSeq: ctx.feed.head() };
      });
    },

    resume(runId: string, principal: Principal): Committed<RunView> {
      return ctx.db.write((tx) => {
        // Row 20 returns to the wait only while its request is still open.
        transitions.apply(
          runId,
          'resume',
          principal,
          { requestOpen: hasOpenRequest(tx, runId) },
          tx,
        );
        return { value: view(tx, runId), changeSeq: ctx.feed.head() };
      });
    },

    /**
     * §5.3 rule 7 (adv-m3 engine #14): a queued run becomes a steer of the head when the head is
     * `running` or `waiting_*`, its runtime steers and the steer may join it (rule 3, row 16b);
     * the queued run then ends (its message now belongs to the head) and the head's view is
     * returned. Otherwise it moves to second place.
     */
    promote(runId: string, principal: Principal): Committed<RunView> {
      return ctx.db.write((tx) => {
        const row = requireRun(tx, runId);
        if (row.status !== 'queued') {
          throw new KodaError('run.invalid_transition', {
            params: { state: row.status, event: 'promote' },
          });
        }
        const steered = steerInto(tx, row, principal);
        if (steered) return { value: view(tx, steered), changeSeq: ctx.feed.head() };
        moveAhead(ctx, tx, { id: runId, sessionId: row.session_id }, 'second');
        ctx.touch(tx, row.conversation_id, row.agent_id);
        return { value: view(tx, runId), changeSeq: ctx.feed.head() };
      });
    },

    removeQueued(runId: string, principal: Principal): Committed<{ ok: true }> {
      return ctx.db.write((tx) => {
        const row = requireRun(tx, runId);
        const mirrored = readMirror(tx, row.session_id) !== undefined;
        const waits = mirrored && row.status === 'held' && row.hold_reason === 'offline';
        if (row.status !== 'queued' && !waits) {
          throw new KodaError('run.invalid_transition', {
            params: { state: row.status, event: 'remove' },
          });
        }
        if (stopOnHost(ctx, tx, runId, { principal }))
          return { value: { ok: true }, changeSeq: ctx.feed.head() };
        transitions.apply(runId, 'stop', principal, {}, tx);
        return { value: { ok: true }, changeSeq: ctx.feed.head() };
      });
    },

    continueQueue(conversationId: string, principal: Principal): Committed<{ ok: true }> {
      return ctx.db.write((tx) => {
        const state = tx.conn
          .prepare('select queue_state from conversations where id = ? and deleted_at is null')
          .pluck()
          .get(conversationId) as string | undefined;
        if (state === undefined) {
          throw new KodaError('conversation.not_found', { params: { id: conversationId } });
        }
        const session = activeSession(tx, conversationId);
        if (state === 'paused_after_failure' && session) {
          ctx.log.append(tx, session.id, { type: 'queue.continued', principal, payload: {} });
          ctx.poke(tx);
        }
        return { value: { ok: true }, changeSeq: ctx.touch(tx, conversationId) };
      });
    },
  };
}

export type RunCommands = ReturnType<typeof createRunCommands>;
