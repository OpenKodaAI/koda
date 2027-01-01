import type { ReasonCode } from '@koda/contracts/entities/guardrails';
import type { Db, WriteTx } from '../../db';
import type { Decision } from '../ports';

/**
 * The next-turn retry grant of external runtimes (L09 §5.8.2 item 7, R76) and the re-raise
 * marker of an expired `limit` / `budget` approval of an external run. Both live **in memory**
 * with the run, never in a column: a Core restart loses them, and the run is then held
 * `approval-expired` again.
 */

export interface RetryGrant {
  toolName: string;
  /** The canonical input hash (`tool_calls.args_digest`) of the call that timed out. */
  inputHash: string;
  /** The reason set of the expired approval. */
  reasons: readonly ReasonCode[];
  approvalId: string;
}

export interface RetryGrants {
  grant(runId: string, grant: RetryGrant, tx: WriteTx): void;
  takeLostRetries(tx: WriteTx): string[];
  /**
   * The expired approval id if the CLI's repeat is allowed by the grant. `decide` ran in full: the grant is used
   * only when that call is the same tool and input and `decide` asked for no reason outside the
   * grant's set (and denied nothing). A matching call with any new reason lapses the grant; any
   * other call leaves it untouched.
   */
  consume(
    runId: string,
    call: { toolName: string; inputHash: string },
    decision: Decision,
  ): string | null;
  /** The approval to raise again before the run's next turn starts (`limit`, `budget`). */
  markReraise(runId: string, approvalId: string, tx: WriteTx): void;
  takeReraise(runId: string, tx: WriteTx): string | undefined;
  /** The grant lapses at the end of that turn. */
  endTurn(runId: string, tx?: WriteTx): void;
  retryApprovalId(runId: string): string | undefined;
  has(runId: string): boolean;
}

export function createRetryGrants(db: Db): RetryGrants {
  const grants = new Map<string, RetryGrant>();
  const reraise = new Map<string, string>();
  const record = db.conn.prepare('insert into approval_retry_waits (run_id) values (?)');
  const remove = db.conn.prepare('delete from approval_retry_waits where run_id = ?');
  const clear = (runId: string, tx: WriteTx) => {
    remove.run(runId);
    tx.afterCommit(() => {
      grants.delete(runId);
      reraise.delete(runId);
    });
  };
  function endTurn(runId: string, tx?: WriteTx): void {
    if (tx) clear(runId, tx);
    else if (grants.has(runId) || reraise.has(runId)) db.write((inner) => clear(runId, inner));
  }
  return {
    grant(runId, grant, tx) {
      record.run(runId);
      tx.afterCommit(() => void grants.set(runId, grant));
    },
    takeLostRetries(tx) {
      return tx.conn
        .prepare('delete from approval_retry_waits returning run_id')
        .pluck()
        .all() as string[];
    },
    consume(runId, call, decision) {
      const grant = grants.get(runId);
      if (!grant || grant.toolName !== call.toolName || grant.inputHash !== call.inputHash) {
        return null;
      }
      endTurn(runId);
      if (decision.decision !== 'ask') return null;
      const allowed = new Set<string>(grant.reasons);
      return decision.reasonCodes.every((code) => allowed.has(code)) ? grant.approvalId : null;
    },
    markReraise(runId, approvalId, tx) {
      record.run(runId);
      tx.afterCommit(() => void reraise.set(runId, approvalId));
    },
    takeReraise(runId, tx) {
      const id = reraise.get(runId);
      if (id !== undefined) clear(runId, tx);
      return id;
    },
    endTurn,
    retryApprovalId: (runId) => grants.get(runId)?.approvalId,
    has: (runId) => grants.has(runId),
  };
}
