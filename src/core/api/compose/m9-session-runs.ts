import type { EngineRuns, RunEventName, TransitionFacts } from '../../engine';
import type { WriteTx } from '../../db';
import { OWN_SOURCE, type ComputerRuns, type StoredSession } from '../../computer';
import type { M3Area } from './m3';
import type { Kernel } from './types';

/** A source that shows the model something and does not taint it (L09 §4.3). */
const EXPOSES_ONLY = new Set(['attachment']);

export interface SessionRunsDeps {
  m3: Pick<M3Area, 'guardrails' | 'safety'>;
  engine: Pick<EngineRuns, 'transitions'>;
}

/** The subject of the approval that starts a desktop session (L23 §5.5). */
export const startSubject = (computerSessionId: string) => `computer:${computerSessionId}`;

/** The run of a computer session (L06 §4.1), as the sessions move it. */
export function sessionRuns(k: Kernel, { m3, engine }: SessionRunsDeps) {
  const { taint } = m3.guardrails.policy;
  const limits = m3.safety.limits.loop;
  const row = k.db.conn.prepare<
    [string],
    { status: string; resume_to: string | null; session_id: string }
  >('SELECT status, resume_to, session_id FROM runs WHERE id = ?');
  const status = (runId: string) => row.get(runId)?.status;

  const move = (runId: string, event: RunEventName, tx: WriteTx, facts: TransitionFacts = {}) =>
    engine.transitions.apply(runId, event, 'system', facts, tx);

  function wait(runId: string, event: 'approval_requested' | 'input_requested', tx: WriteTx) {
    // A run that already waits for something else, or that ended, stays as it is.
    if (status(runId) !== 'running') return;
    move(runId, event, tx);
    tx.afterCommit(() => limits.leaveRunning(runId));
  }

  const runs: ComputerRuns = {
    setWaiting(runId, waiting) {
      if (!k.db.conn.open) return;
      if (waiting !== null) {
        const event = waiting === 'input' ? 'input_requested' : 'approval_requested';
        k.db.write((tx) => wait(runId, event, tx));
        return;
      }
      const run = row.get(runId);
      const waits =
        run?.status === 'waiting_input' ||
        (run?.status === 'paused' && run.resume_to === 'waiting_input');
      if (!waits) return;
      k.db.write((tx) => {
        move(runId, 'answered', tx);
        tx.afterCommit(() => {
          if (status(runId) === 'running') limits.enterRunning(runId);
        });
      });
    },
    holdExpired(runId) {
      if (!k.db.conn.open || status(runId) !== 'waiting_input') return;
      k.db.write((tx) => move(runId, 'unknown_expired', tx));
    },
    taintSources(runId) {
      const sessionId = row.get(runId)?.session_id;
      if (sessionId === undefined || taint.state(sessionId) !== 'tainted') return [];
      return taint.sources(sessionId).flatMap((source): { kind: string; ref: string | null }[] => {
        if (EXPOSES_ONLY.has(source)) return [];
        const at = source.indexOf(':');
        return at < 0
          ? [{ kind: source, ref: null }]
          : [{ kind: source.slice(0, at), ref: source.slice(at + 1) }];
      });
    },
    markSeen(runId, computerSessionId) {
      const sessionId = row.get(runId)?.session_id;
      if (sessionId === undefined) return;
      const source = `${OWN_SOURCE}:${computerSessionId}`;
      if (taint.state(sessionId) === 'tainted' && taint.sources(sessionId).includes(source)) return;
      k.db.write((tx) => taint.raise(sessionId, 'tainted', source, tx));
    },
  };

  const asked = k.db.conn
    .prepare<[string], string>(
      "SELECT id FROM approvals WHERE state = 'pending' AND subject_ref = ?",
    )
    .pluck();

  /**
   * After a crash (L23 §6). A run that waited for the person of a session waits for nothing now, and
   * the question of a session that is over closes. The engine decides about the call that ran.
   */
  function settle(tx: WriteTx, session: StoredSession) {
    const approvalId = asked.get(startSubject(session.id));
    const waits = status(session.run_id);
    if (waits === 'waiting_input' || (approvalId !== undefined && waits === 'waiting_approval'))
      move(session.run_id, 'boot_found', tx, { requestOpen: false, autoResume: false });
    if (approvalId !== undefined) m3.safety.approvals.withdraw(tx, approvalId);
  }

  return { runs, wait, settle, status, limits };
}

export type SessionRuns = ReturnType<typeof sessionRuns>;
