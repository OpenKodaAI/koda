import type { LinkInput } from '@koda/contracts/link/run-bundle';
import type { PermissionMode } from '@koda/contracts/entities/common';
import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';
import { isKodaError } from '../../kernel';
import { finalMessage } from '../channels/worker-rows';
import { gitStore } from '../checkpoints/git-store';
import { capForPrincipal } from '../queue/check-run';
import type { RunCommands } from '../runs/commands';
import type { EngineCtx } from '../runs/context';
import type { RunTransitions } from '../runs/ports';
import { hasUnknownStep, NON_TERMINAL_SQL, requireRun } from '../runs/rows';
import { closeSession } from '../sessions/sessions';
import { forgetSession } from './forget';
import { seedHistory, type HistoryMessage } from './history';
import { pageOfLog, type LogPage, type PageFiles } from './page';
import { appendGiven, startGivenRun, type GivenRun } from './start';

const LISTENS: ReadonlySet<string> = new Set(['running', 'waiting_approval', 'waiting_input']);

/** The engine of a host, as the desktop that it serves works with it (L24b §5.15, §5.24). */
export function createGivenRuns(
  ctx: EngineCtx,
  transitions: RunTransitions,
  commands: Pick<RunCommands, 'stop'>,
) {
  const places = gitStore(ctx);
  const beside: PageFiles = {
    files: (messageId) => ctx.mirrorFiles?.of(messageId) ?? [],
    artifacts: (ids) => ctx.mirrorArtifacts?.of(ids) ?? [],
  };
  return {
    start: (tx: WriteTx, input: GivenRun) => startGivenRun(ctx, tx, input, ctx.mirrorFiles),
    seed: (
      tx: WriteTx,
      given: { conversationId: string; messages: readonly HistoryMessage[]; principal: Principal },
    ) => seedHistory(ctx, tx, given, ctx.mirrorFiles),

    /** A word to a run at work. False when it can take none: the desktop queues it then. */
    steer(tx: WriteTx, runId: string, input: LinkInput, principal: Principal): boolean {
      const run = requireRun(tx, runId);
      const mode = run.permission_mode as PermissionMode;
      if (!LISTENS.has(run.status) || capForPrincipal(mode, principal) !== mode) return false;
      if (run.runtime !== 'native' && !ctx.cli?.canSteer(runId)) return false;
      transitions.apply(
        runId,
        'steer',
        principal,
        { steerMayJoin: true, unknownPending: hasUnknownStep(tx, runId) },
        tx,
      );
      const { messageId } = input;
      appendGiven(
        ctx,
        tx,
        {
          ...{ sessionId: run.session_id, conversationId: run.conversation_id },
          ...{ input, principal, nextOrd: 1, joins: runId },
        },
        ctx.mirrorFiles,
      );
      ctx.log.append(tx, run.session_id, {
        type: 'run.steered',
        ...{ principal, runId, messageId },
        payload: { runId, messageId },
      });
      ctx.touch(tx, run.conversation_id, run.agent_id);
      return true;
    },

    /** The desktop left the session. What still runs in it ends with it. */
    close(tx: WriteTx, sessionId: string, principal: Principal): void {
      const live = tx.conn
        .prepare(`select id from runs where session_id = ? and status in ${NON_TERMINAL_SQL}`)
        .pluck()
        .all(sessionId) as string[];
      for (const runId of live) commands.stop({ runId }, principal, tx);
      closeSession(ctx, tx, sessionId, principal);
    },

    /** The rows of a session that the desktop has and that nobody works in any more. */
    forget: (tx: WriteTx, sessionId: string) => forgetSession(ctx, tx, sessionId),

    /** What the desktop answered to a write that waited (L24b §5.19). It is this host's to write. */
    deferredResult(
      tx: WriteTx,
      { runId, ...answer }: { runId: string; callId: string; service: string; result: unknown },
    ): void {
      const run = requireRun(tx, runId);
      ctx.log.append(tx, run.session_id, {
        type: 'home.deferred_result',
        ...{ principal: 'system', runId, stepId: answer.callId },
        payload: { ...answer, runId },
      });
    },
    /** What a run said in the end. */
    lastWords: (runId: string): string | undefined => finalMessage(ctx.db, runId)?.text,

    page: (sessionId: string, range: { after: number; limit: number }) =>
      pageOfLog(ctx.log, sessionId, range, beside),

    /** Where the files stood at a message, while Git still keeps that place (L20 §5.10). */
    async checkpoint(sessionId: string, messageId: string): Promise<string | null> {
      const worktree = ctx.db.conn
        .prepare(
          `select p.worktree_id from sessions s join conversations p on p.id = s.conversation_id
            join messages m on m.session_id = s.id and m.id = ? where s.id = ?`,
        )
        .pluck()
        .get(messageId, sessionId) as string | null | undefined;
      if (!worktree) return null;
      await ctx.git?.settled(worktree);
      try {
        return places.forkSource(worktree, messageId).ref;
      } catch (error) {
        if (isKodaError(error) && error.code === 'fork.invalid_point') return null;
        throw error;
      }
    },
  };
}

export type GivenRuns = ReturnType<typeof createGivenRuns>;
export type { GivenRun, HistoryMessage, LogPage };
