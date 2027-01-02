import { createHash } from 'node:crypto';
import type { ApprovalSnapshot } from './ports';

/** An approval that blocks no run has its own `apr:` row; a blocking one shares its run's row. */
export function isStandalone(approval: ApprovalSnapshot): boolean {
  return !approval.blocking || approval.runId === null;
}

/** The `coalesce_key` of the requests of one agent in one conversation (L25 §5.5). */
export const askKey = ({
  id,
  conversationId,
  agentId,
}: Pick<ApprovalSnapshot, 'id' | 'conversationId' | 'agentId'>): string =>
  conversationId === null ? `ask:${id}` : `ask:${conversationId}:${agentId ?? ''}`;

/** The `needs_you.key` an approval's decision item carries (L25 §2.2, §5.13). */
export function approvalKey(approval: ApprovalSnapshot): string {
  return isStandalone(approval) ? `apr:${approval.id}` : `run:${approval.runId}`;
}

/** `/chat/<cnv>` with the message when known; the inbox when the approval has no conversation. */
export function chatHref(conversationId: string | null, messageId?: string | null): string {
  if (conversationId === null) return '/inbox';
  return messageId ? `/chat/${conversationId}?message=${messageId}` : `/chat/${conversationId}`;
}

/** The `needs_you.key` of a task's held pushes (L25 §5.13). */
export const pushKey = (taskId: string): string => `push:${taskId}`;

/**
 * The `needs_you.key` of a call of a host that waits for a decision (L25 §5.13). The host chose its
 * name, and a key takes fewer characters than a name may have.
 */
export const homeKey = (callId: string): string =>
  `home:${/^\w+$/.test(callId) ? callId : createHash('sha256').update(callId).digest('hex')}`;

const DEFERRED = 'deferred:';
/** The `coalesce_key` of the item of that call. */
export const deferredKey = (callId: string): string => DEFERRED + callId;
export const callOfKey = (key: string): string | undefined =>
  key.startsWith(DEFERRED) ? key.slice(DEFERRED.length) : undefined;

export const taskHref = (taskId: string): string => `/tasks/${taskId}`;

/**
 * The families of `needs_you` rows. An item can carry another key, which has no row and is settled by
 * its owner only: `mcp-review:` (R4741).
 */
export const hasRow = (column: string): string =>
  `(${column} glob 'run:*' or ${column} glob 'apr:*' or ${column} glob 'push:*' or ${column} glob 'home:*')`;
