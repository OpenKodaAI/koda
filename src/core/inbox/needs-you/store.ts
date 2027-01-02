import type { WriteTx } from '../../db';
import type { NeedsYouReason } from '@koda/contracts/entities/inbox';
import { hasRow } from '../producers/keys';

/** `needs_you` rows (L25 §2.4): the table and nothing else. */

export interface NeedsYouRow {
  key: string;
  reason: NeedsYouReason;
  runId: string | null;
  approvalId: string | null;
  agentId: string | null;
  conversationId: string | null;
  taskId: string | null;
  inboxItemId: string | null;
  titleKey: string;
  titleParams: Record<string, string | number>;
  href: string;
  pendingSince: number;
  expiresAt: number | null;
}

export interface NeedsYouDbRow {
  key: string;
  reason: string;
  run_id: string | null;
  approval_id: string | null;
  agent_id: string | null;
  conversation_id: string | null;
  task_id: string | null;
  inbox_item_id: string | null;
  title_key: string;
  title_params: string;
  href: string;
  pending_since: number;
  expires_at: number | null;
}

export const NEEDS_YOU_COLUMNS = `key, reason, run_id, approval_id, agent_id, conversation_id,
  task_id, inbox_item_id, title_key, title_params, href, pending_since, expires_at`;

function fromDb(row: NeedsYouDbRow): NeedsYouRow {
  return {
    key: row.key,
    reason: row.reason as NeedsYouReason,
    runId: row.run_id,
    approvalId: row.approval_id,
    agentId: row.agent_id,
    conversationId: row.conversation_id,
    taskId: row.task_id,
    inboxItemId: row.inbox_item_id,
    titleKey: row.title_key,
    titleParams: JSON.parse(row.title_params) as Record<string, string | number>,
    href: row.href,
    pendingSince: row.pending_since,
    expiresAt: row.expires_at,
  };
}

export function getRow(tx: WriteTx, key: string): NeedsYouRow | undefined {
  const row = tx.conn
    .prepare(`select ${NEEDS_YOU_COLUMNS} from needs_you where key = ?`)
    .get(key) as NeedsYouDbRow | undefined;
  return row ? fromDb(row) : undefined;
}

export function putRow(tx: WriteTx, row: NeedsYouRow): void {
  tx.conn
    .prepare(
      `insert or replace into needs_you (${NEEDS_YOU_COLUMNS})
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      row.key,
      row.reason,
      row.runId,
      row.approvalId,
      row.agentId,
      row.conversationId,
      row.taskId,
      row.inboxItemId,
      row.titleKey,
      JSON.stringify(row.titleParams),
      row.href,
      row.pendingSince,
      row.expiresAt,
    );
}

export function deleteRow(tx: WriteTx, key: string): boolean {
  return tx.conn.prepare('delete from needs_you where key = ?').run(key).changes > 0;
}

/** Rows of the families this projection produces (`run:`, `apr:`, `push:` and `home:`). */
export function deleteProducedRows(tx: WriteTx): void {
  tx.conn.prepare(`delete from needs_you where ${hasRow('key')}`).run();
}

export function countRows(tx: Pick<WriteTx, 'conn'>): number {
  return tx.conn.prepare('select count(*) from needs_you').pluck().get() as number;
}

/**
 * The unread or snoozed inbox item that carries `key` (L25 §2.4): the row's `inbox_item_id`. The
 * newest one wins when a hold produced several. A request can share its item with others, which
 * carries the key of the first of them: `askKey` finds it.
 */
export function itemOfKey(tx: WriteTx, key: string, askKey?: string): string | null {
  return (
    (tx.conn
      .prepare(
        `select id from inbox_items where (needs_you_key = ? or coalesce_key = ?)
           and read_at is null order by at desc, id desc limit 1`,
      )
      .pluck()
      .get(key, askKey ?? null) as string | undefined) ?? null
  );
}

export function sameRow(a: NeedsYouRow, b: NeedsYouRow): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
