import * as z from 'zod';
import { ApprovalAnswerSchema, type ApprovalAnswer } from '@koda/contracts/entities/approval';
import { PrincipalSchema } from '@koda/contracts/schemas/principal';
import type { Principal } from '@koda/contracts/principal';
import type { Db, WriteTx } from '../../db';

/** Rows of `host_approvals`: the approvals of hosts and the answers that they still owe (§2.5). */

const RowSchema = z.object({
  approval_id: z.string(),
  host_id: z.string(),
  run_id: z.string(),
  state: z.enum(['pending', 'forwarding', 'answered', 'expired', 'resolved']),
  answer_json: z
    .string()
    .nullable()
    .transform((text) => (text === null ? null : ApprovalAnswerSchema.parse(JSON.parse(text)))),
  answered_by: PrincipalSchema.nullable(),
  answered_at: z.int().nullable(),
});
export type HostApproval = z.infer<typeof RowSchema>;
export type Outcome = 'applied' | 'expired' | 'already_resolved';

type Reader = Pick<Db, 'conn'>;
const SELECT = `select approval_id, host_id, run_id, state, answer_json, answered_by, answered_at
  from host_approvals`;
const parse = (rows: unknown[]) => rows.map((row) => RowSchema.parse(row));

export const hostApproval = (db: Reader, id: string): HostApproval | undefined =>
  parse(db.conn.prepare(`${SELECT} where approval_id = ?`).all(id))[0];

/** Nobody knows yet how these end. */
export const openOfHost = (db: Reader, hostId: string): HostApproval[] =>
  parse(
    db.conn
      .prepare(
        `${SELECT} where host_id = ? and state in ('pending', 'forwarding')
          order by answered_at, created_at, rowid`,
      )
      .all(hostId),
  );

export const openOfSession = (db: Reader, sessionId: string): HostApproval[] =>
  parse(
    db.conn
      .prepare(
        `${SELECT} where state in ('pending', 'forwarding')
          and run_id in (select id from runs where session_id = ?)`,
      )
      .all(sessionId),
  );

export function addHostApproval(
  tx: WriteTx,
  row: { id: string; hostId: string; runId: string; now: number },
): void {
  tx.conn
    .prepare(
      `insert into host_approvals (approval_id, host_id, run_id, created_at, updated_at)
       values (@id, @hostId, @runId, @now, @now)`,
    )
    .run(row);
}

export function forwarding(
  tx: WriteTx,
  id: string,
  { answer, by, at }: { answer: ApprovalAnswer; by: Principal; at: number },
): boolean {
  return (
    tx.conn
      .prepare(
        `update host_approvals set state = 'forwarding', answer_json = @answer, answered_by = @by,
           answered_at = @at, updated_at = @at where approval_id = @id and state = 'pending'`,
      )
      .run({ id, answer: JSON.stringify(answer), by, at }).changes === 1
  );
}

export function closeHostApproval(
  tx: WriteTx,
  id: string,
  end: {
    state: 'answered' | 'expired' | 'resolved';
    outcome: Outcome | null;
    reason: string | null;
    now: number;
  },
): void {
  tx.conn
    .prepare(
      `update host_approvals set state = @state, outcome = @outcome, reason = @reason,
         updated_at = @now where approval_id = @id`,
    )
    .run({ ...end, id });
}
