import { Buffer } from 'node:buffer';
import * as z from 'zod';
import type { Approval, ApprovalKind, ApprovalState } from '@koda/contracts/entities/approval';
import type { Principal } from '@koda/contracts/principal';
import { KodaError } from '../../kernel';
import type { ApprovalsContext } from './context';
import { APPROVAL_COLUMNS, toApproval, type ApprovalRow } from './rows';

/** `approvals.list` (L09 §3.1): newest first, `id` breaking ties, pages of up to 200. */

export const APPROVALS_PAGE = 200;

export interface ListApprovalsInput {
  state: ApprovalState;
  kind?: ApprovalKind | undefined;
  sessionId?: string | undefined;
  cursor?: string | undefined;
}

const Cursor = z.tuple([z.number().int(), z.string()]);

function decode(text: string): z.infer<typeof Cursor> {
  try {
    const parsed = Cursor.safeParse(JSON.parse(Buffer.from(text, 'base64url').toString()));
    if (parsed.success) return parsed.data;
  } catch {
    // fall through
  }
  throw new KodaError('rpc.invalid_input', { detail: 'cursor' });
}

const encode = (row: ApprovalRow) =>
  Buffer.from(JSON.stringify([row.requested_at, row.id])).toString('base64url');

export function listApprovals(
  ctx: Pick<ApprovalsContext, 'db' | 'runs' | 'calls' | 'remoteCalls'>,
  input: ListApprovalsInput,
  viewer?: Principal,
): { items: Approval[]; nextCursor: string | null } {
  const where = ['state = @state'];
  const params: Record<string, unknown> = { state: input.state, limit: APPROVALS_PAGE + 1 };
  if (input.kind !== undefined) {
    where.push('kind = @kind');
    params.kind = input.kind;
  }
  if (input.sessionId !== undefined) {
    where.push('session_id = @sessionId');
    params.sessionId = input.sessionId;
  }
  if (input.cursor !== undefined) {
    const [at, id] = decode(input.cursor);
    where.push('(requested_at < @at or (requested_at = @at and id < @id))');
    params.at = at;
    params.id = id;
  }
  const rows = ctx.db.conn
    .prepare(
      `select ${APPROVAL_COLUMNS} from approvals where ${where.join(' and ')}
       order by requested_at desc, id desc limit @limit`,
    )
    .all(params) as ApprovalRow[];
  const page = rows.slice(0, APPROVALS_PAGE);
  const last = page.at(-1);
  return {
    items: page.map((row) => toApproval(ctx, row, viewer)),
    nextCursor: rows.length > APPROVALS_PAGE && last ? encode(last) : null,
  };
}
