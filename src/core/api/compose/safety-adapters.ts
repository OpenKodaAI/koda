import type { ApprovalBlocks } from './approval-blocks';
import type { WriteTx } from '../../db';
import type { EngineRuns, TransitionFacts } from '../../engine';
import type {
  ApprovalCalls,
  ApprovalLog,
  ApprovalRules,
  ApprovalRuns,
  CoveredTicket,
  CoveredWrites,
  GuardrailsPolicy,
  RunFacts,
} from '../../guardrails';
import { isKodaError } from '../../kernel';
import type { CoveredSigning } from './covered';
import type { Late } from './late';
import type { Kernel } from './types';

/**
 * The ports package A consumes, over the real owners (M3 integration): M's protocol, S's run
 * transitions and session log, G's rule store, and the runner's call side until N lands.
 */

/** M's protocol as A consumes it: values are signed through the `COVERED_ROWS` entry. */
export function safetyCovered(signing: CoveredSigning): CoveredWrites {
  return {
    async prepare(changes) {
      const raw = await signing.prepare(changes);
      const ticket: CoveredTicket = {
        sign(table, key, values, tx) {
          // `guardrail_state` is the protocol's own row: M writes it (with its MAC) from the
          // values announced at `prepare`; A stores the same values and that MAC.
          if (table === 'guardrail_state') {
            signing.apply(tx, raw);
            return tx.conn
              .prepare('select mac from guardrail_state where id = 1')
              .pluck()
              .get() as string;
          }
          return signing.macOf(table, key, values, tx, raw);
        },
        apply: (tx) => signing.apply(tx, raw),
      };
      return ticket;
    },
  };
}

/** S's run transitions as approvals move a run (L06 §4.1 rows 9–14, 23, 23a). */
export function approvalRunsOf(k: Pick<Kernel, 'db'>, runs: Late<EngineRuns>): ApprovalRuns {
  const select = k.db.conn.prepare(
    `select id, root_run_id, session_id, conversation_id, agent_id, unattended, runtime, status,
       hold_reason from runs where id = ?`,
  );
  const apply = (
    runId: string,
    event: Parameters<EngineRuns['transitions']['apply']>[1],
    tx: WriteTx,
    facts: TransitionFacts = {},
  ) => {
    runs.get().transitions.apply(runId, event, 'system', facts, tx);
  };
  const status = k.db.conn.prepare('select status from runs where id = ?').pluck();
  const kindOf = k.db.conn.prepare('select kind from approvals where id = ?').pluck();
  return {
    facts(runId): RunFacts | undefined {
      const row = select.get(runId) as
        | {
            id: string;
            root_run_id: string | null;
            session_id: string;
            conversation_id: string;
            agent_id: string;
            unattended: number | null;
            runtime: string | null;
            status: string;
            hold_reason: string | null;
          }
        | undefined;
      if (!row) return undefined;
      return {
        id: row.id,
        rootRunId: row.root_run_id ?? row.id,
        sessionId: row.session_id,
        conversationId: row.conversation_id,
        agentId: row.agent_id,
        unattended: row.unattended === 1,
        runtime: row.runtime === null || row.runtime === 'native' ? 'native' : 'external',
        status: row.status,
        holdReason: row.hold_reason,
      };
    },
    expired(runId, approval, tx) {
      apply(
        runId,
        approval.kind === 'outcome_unknown' ? 'unknown_expired' : 'approval_expired',
        tx,
        { approvalKind: approval.kind },
      );
    },
    answered(runId, approval, effect, tx) {
      if (effect === 'stop') apply(runId, 'stop', tx);
      else if (approval.kind === 'outcome_unknown' && status.get(runId) !== 'waiting_approval')
        // Row 19b: a paused, interrupted or held run whose unknown call is resolved.
        apply(runId, 'unknown_resolved', tx);
      // Row 9: answered while waiting (an `outcome_unknown` answer included, L06 §4.1).
      else apply(runId, 'answered', tx, { approvalKind: approval.kind });
    },
    // Row 13: a Retry that asked again leaves the run waiting on the new card (adv-m3 engine #1).
    retried(runId, outcome, tx) {
      apply(runId, 'retry', tx, { requestOpen: outcome.kind === 'waiting_approval' });
    },
    // Row 14's guard reads the expired approval's kind (`tool`, `instructions.write`, `egress`).
    continuedWithout(runId, approvalId, tx) {
      const kind = kindOf.get(approvalId) as string | undefined;
      apply(runId, 'continue_without', tx, kind === undefined ? {} : { approvalKind: kind });
    },
  };
}

/** S's session log lines of an approval (L06 §3.4). */
const isMirror = (tx: WriteTx, sessionId: string): boolean =>
  tx.conn
    .prepare('select 1 from sessions where id = ? and sync_state is not null')
    .get(sessionId) !== undefined;

export function approvalLogOf(
  runs: Late<EngineRuns>,
  blocks?: Pick<ApprovalBlocks, 'onLine'>,
): ApprovalLog {
  return {
    append(sessionId, event, tx) {
      // The log of a mirror is its host's. The approval itself shows what waits (L24b §5.19).
      if (isMirror(tx, sessionId)) return;
      // L09 §5.8.2 step 2: the decision block on the agent message follows the line.
      blocks?.onLine(event, tx);
      const runId = event.type === 'approval.requested' ? event.runId : undefined;
      runs.get().log.append(tx, sessionId, {
        type: event.type,
        runId: runId ?? null,
        stepId: null,
        payload: { approvalId: event.approvalId, ...(runId === undefined ? {} : { runId }) },
        principal: 'system',
      });
    },
  };
}

/** G's rule store behind "Always allow" (§5.8.2 item 5); `null` when it cannot be signed now. */
export function approvalRulesOf(policy: GuardrailsPolicy): ApprovalRules {
  return {
    async prepare(input) {
      try {
        const prepared = await policy.rules.prepareCreate(input.rule, input.principal, {
          source: 'approval',
          approvalId: input.approvalId,
          pending: input.status === 'pending_confirmation',
        });
        return { commit: (tx) => prepared.commit(tx) };
      } catch (error) {
        if (isKodaError(error) && error.code === 'vault.locked') return null;
        throw error;
      }
    },
  };
}

/**
 * Until the runner (N) owns the waiting call: the call row is read from `tool_calls`; settling and
 * re-deciding are the runner's, so Retry of a native call answers `approval.not_expired` (nothing
 * is executed, fail closed).
 */
export function interimCalls(k: Pick<Kernel, 'db' | 'logger'>): ApprovalCalls {
  const select = k.db.conn.prepare(
    'select status, args_digest, executor, classes from tool_calls where step_id = ?',
  );
  return {
    info(stepId) {
      const row = select.get(stepId) as
        { status: string; args_digest: string; executor: string; classes: string } | undefined;
      if (!row) return undefined;
      let classes: string[] = [];
      try {
        const parsed: unknown = JSON.parse(row.classes);
        if (Array.isArray(parsed)) classes = parsed.filter((c) => typeof c === 'string');
      } catch {
        classes = [];
      }
      return {
        status: row.status,
        argsDigest: row.args_digest,
        executor: row.executor === 'runtime' ? 'runtime' : 'koda',
        classes: classes as never,
      };
    },
    settle(stepId) {
      k.logger.debug('approval settled with no runner attached', { stepId });
    },
    resolveUnknown(stepId) {
      k.logger.debug('outcome resolved with no runner attached', { stepId });
    },
    decideAgain: () => undefined,
  };
}
