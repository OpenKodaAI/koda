import type { ApprovalNews, SessionService } from '../../computer';
import { startSubject, type SessionRuns } from './m9-session-runs';
import type { Kernel } from './types';

const DENIED = new Set(['deny', 'skip', 'stop']);
const OVER = new Set(['failed', 'cancelled', 'interrupted']);

/**
 * What happens to the run of a live session: its end, a pause, its questions and its sources
 * (L23 §4.1). Those events are only stored, so the rows are read after a change.
 */
export function watchRuns(k: Kernel, sessions: SessionService, runs: SessionRuns): () => void {
  const open = k.db.conn.prepare<[string, string], { id: string }>(
    `SELECT id FROM approvals WHERE run_id = ? AND state = 'pending' AND blocking = 1
        AND coalesce(subject_ref, '') <> ?`,
  );
  const read = k.db.conn.prepare<[string], { state: string; answer: string | null }>(
    'SELECT state, answer FROM approvals WHERE id = ?',
  );
  /** The open questions, each with its run. */
  const asked = new Map<string, string>();

  function newsOf(id: string): ApprovalNews | undefined {
    const row = read.get(id);
    if (row?.state === 'pending') return undefined;
    if (row?.state === 'expired') return 'expired';
    if (row?.state !== 'answered' || row.answer === null) return 'cancelled';
    return DENIED.has(row.answer) ? 'denied' : 'allowed';
  }

  function look() {
    if (!k.db.conn.open) return;
    for (const [id, runId] of asked) {
      const news = newsOf(id);
      if (news === undefined) continue;
      asked.delete(id);
      sessions.onApproval(runId, id, news);
    }
    for (const { id, runId, kind } of sessions.live()) {
      const status = runs.status(runId);
      if (status === undefined || status === 'completed' || OVER.has(status)) {
        void sessions.end(id, status === 'completed' ? 'completed' : 'run_ended');
        continue;
      }
      // A page can wait for its run. Nobody leaves the screen to a run that stands still.
      if (status === 'paused' && kind === 'desktop') {
        void sessions.end(id, 'run_ended');
        continue;
      }
      for (const { id: approvalId } of open.all(runId, startSubject(id))) {
        if (asked.has(approvalId)) continue;
        asked.set(approvalId, runId);
        sessions.onApproval(runId, approvalId, 'requested');
      }
      const live = sessions.machine.live.get(id);
      if (live) sessions.onTaint(live.actor.sessionId);
    }
  }

  return k.bus.on('feed.appended', () => {
    if (asked.size > 0 || sessions.machine.live.size > 0) k.db.whenIdle(look);
  });
}
