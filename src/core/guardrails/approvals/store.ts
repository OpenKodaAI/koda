import type { ApprovalAnswer, ApprovalKind } from '@koda/contracts/entities/approval';
import type { Principal } from '@koda/contracts/principal';
import type { Db, WriteTx } from '../../db';
import { APPROVAL_COLUMNS, type ApprovalRow } from './rows';
import type { CopyEnd } from './copies';
import type { CancelReason } from './ports';

/** The SQL of `approvals` (L09 §2.2). Every state change is a compare-and-set on `pending`. */

export interface InsertApproval {
  id: string;
  kind: ApprovalKind;
  answerableBy: 'any' | 'local-desktop';
  blocking: boolean;
  runId: string | null;
  sessionId: string | null;
  conversationId: string | null;
  messageId: string | null;
  stepId: string | null;
  agentId: string | null;
  toolName: string | null;
  classes: string;
  reasonCodes: string;
  target: string | null;
  subjectRef: string | null;
  requestingDeviceId: string | null;
  details: string;
  options: string;
  alwaysOffered: boolean;
  proposedRule: string | null;
  unattended: boolean;
  requestedAt: number;
  expiresAt: number | null;
  /** Of a copy. */
  hostId?: string;
}

export interface ApprovalStore {
  get(id: string): ApprovalRow | undefined;
  insert(tx: WriteTx, row: InsertApproval): void;
  /** Pending blocking approvals of a run (the max-8 rule, §5.8.2 item 4). */
  pendingCount(runId: string): number;
  /** The pending approval of a step, if any (Retry returns it, §5.8.2 item 6). */
  pendingOfStep(stepId: string): ApprovalRow | undefined;
  /** Newest pending approval of a run of `kind` (re-raised `limit` / `budget`). */
  pendingOfRun(runId: string, kind: ApprovalKind): ApprovalRow | undefined;
  /** `pending` → `answered`; false when it was not pending any more. */
  answer(
    tx: WriteTx,
    id: string,
    answer: ApprovalAnswer,
    by: Principal,
    at: number,
    ruleId: string | null,
  ): boolean;
  /** `pending` → `expired`. */
  expire(tx: WriteTx, id: string): boolean;
  /** `pending` → `cancelled` with `reason`. */
  cancel(tx: WriteTx, id: string, reason: CancelReason): boolean;
  /** What the host says of a copy; false when that is known already. */
  endCopy(tx: WriteTx, id: string, end: CopyEnd): boolean;
  /** Pending rows due at `now` (oldest first). */
  due(now: number): ApprovalRow[];
  /** The earliest `expires_at` of a pending row, or null. */
  nextExpiry(): number | null;
  /** Pending rows matching a filter, for the cancel passes of §4.1. */
  pendingWhere(filter: { runId?: string; agentId?: string; all?: boolean }): ApprovalRow[];
}

const stored = (answer: ApprovalAnswer): [ApprovalAnswer, number] =>
  answer === 'allow-session' ? ['allow-once', 1] : [answer, 0];

/** The approvals of a host are settled there. */
const OPEN_HERE = "where state = 'pending' and host_id is null";

export function createApprovalStore(db: Db): ApprovalStore {
  const c = db.conn;
  const getStmt = c.prepare(`select ${APPROVAL_COLUMNS} from approvals where id = ?`);
  const insertStmt = c.prepare(
    `insert into approvals (id, kind, answerable_by, blocking, run_id, session_id,
       conversation_id, message_id, step_id, agent_id, tool_name, classes, reason_codes, target, subject_ref,
       details, options, always_offered, proposed_rule, unattended, state, requested_at,
       expires_at, requesting_device_id, host_id)
     values (@id, @kind, @answerableBy, @blocking, @runId, @sessionId, @conversationId,
       @messageId, @stepId, @agentId, @toolName, @classes, @reasonCodes, @target, @subjectRef, @details,
       @options, @alwaysOffered, @proposedRule, @unattended, 'pending', @requestedAt, @expiresAt,
       @requestingDeviceId, @hostId)`,
  );
  const countStmt = c
    .prepare(
      `select count(*) from approvals where run_id = ? and state = 'pending' and blocking = 1`,
    )
    .pluck();
  const ofStep = c.prepare(
    `select ${APPROVAL_COLUMNS} from approvals where step_id = ? and state = 'pending'
     order by requested_at desc, id desc limit 1`,
  );
  const ofRun = c.prepare(
    `select ${APPROVAL_COLUMNS} from approvals where run_id = ? and kind = ? and state = 'pending'
     order by requested_at desc, id desc limit 1`,
  );
  const answerStmt = c.prepare(
    `update approvals set state = 'answered', answer = ?, session_grant = ?, answered_by = ?, answered_at = ?,
       resolution_reason = 'answered', rule_id = ?
     where id = ? and state = 'pending'
       and (expires_at is null or expires_at > ? or host_id is not null)`,
  );
  const expireStmt = c.prepare(
    `update approvals set state = 'expired', resolution_reason = 'expired'
     where id = ? and state = 'pending'`,
  );
  const cancelStmt = c.prepare(
    `update approvals set state = 'cancelled', resolution_reason = ?
     where id = ? and state = 'pending'`,
  );
  const endCopyStmt = c.prepare(
    `update approvals set state = @state, answer = @answer, session_grant = @grant,
       answered_by = @by, answered_at = @at, resolution_reason = @reason
     where id = @id and host_id is not null
       and (state <> @state or answer is not @answer or answered_by is not @by)`,
  );
  const dueStmt = c.prepare(
    `select ${APPROVAL_COLUMNS} from approvals
     where state = 'pending' and host_id is null and expires_at is not null and expires_at <= ?
     order by expires_at, id`,
  );
  const nextStmt = c
    .prepare(
      `select min(expires_at) from approvals
        where state = 'pending' and host_id is null and expires_at is not null`,
    )
    .pluck();
  const byRun = c.prepare(`select ${APPROVAL_COLUMNS} from approvals ${OPEN_HERE} and run_id = ?`);
  const byAgent = c.prepare(
    `select ${APPROVAL_COLUMNS} from approvals ${OPEN_HERE} and agent_id = ?`,
  );
  const all = c.prepare(`select ${APPROVAL_COLUMNS} from approvals ${OPEN_HERE}`);

  return {
    get: (id) => getStmt.get(id) as ApprovalRow | undefined,
    insert(_tx, row) {
      insertStmt.run({
        ...row,
        hostId: row.hostId ?? null,
        blocking: row.blocking ? 1 : 0,
        alwaysOffered: row.alwaysOffered ? 1 : 0,
        unattended: row.unattended ? 1 : 0,
      });
    },
    pendingCount: (runId) => Number(countStmt.get(runId)),
    pendingOfStep: (stepId) => ofStep.get(stepId) as ApprovalRow | undefined,
    pendingOfRun: (runId, kind) => ofRun.get(runId, kind) as ApprovalRow | undefined,
    answer: (_tx, id, answer, by, at, ruleId) =>
      // An answer at or past `expires_at` never wins, even when the expiry timer is late (a
      // machine that slept; adv-m3 guardrails #24).
      answerStmt.run(...stored(answer), by, at, ruleId, id, at).changes === 1,
    expire: (_tx, id) => expireStmt.run(id).changes === 1,
    cancel: (_tx, id, reason) => cancelStmt.run(reason, id).changes === 1,
    endCopy(_tx, id, end) {
      const given = end.state === 'answered';
      const [answer, grant] = given ? stored(end.answer) : [null, 0];
      const reason = end.state === 'cancelled' ? end.reason : end.state;
      const { by, at } = given ? end : { by: null, at: null };
      return endCopyStmt.run({ id, state: end.state, answer, grant, by, at, reason }).changes === 1;
    },
    due: (now) => dueStmt.all(now) as ApprovalRow[],
    nextExpiry() {
      const value = nextStmt.get() as number | null;
      return value ?? null;
    },
    pendingWhere(filter) {
      if (filter.runId !== undefined) return byRun.all(filter.runId) as ApprovalRow[];
      if (filter.agentId !== undefined) return byAgent.all(filter.agentId) as ApprovalRow[];
      return filter.all ? (all.all() as ApprovalRow[]) : [];
    },
  };
}
