import type { Principal } from '@koda/contracts/principal';
import {
  publishEvent,
  type ChangeFeed,
  type Db,
  type EventPublisher,
  type KernelMeta,
  type WriteTx,
} from '../../db';
import type { Clock, IdGenerator, Logger } from '../../kernel';
import type { TaskBoard } from '../board';
import type { LinkRow, LinkStore, PauseReason } from './links';
import type { Outbox, OutboxRow } from './outbox';
import type { SourceDirectory, LinkedSource, Transport } from './ports';

/** What the parts of the task sync share. */

export interface SyncAccount {
  id: string;
  integrationId: string;
  status: 'connected' | 'expired' | 'error';
}

/** A notice about changes that a removed link had not sent. It names no value. */
export interface RemovedLink {
  linkId: string;
  source: LinkedSource;
  scopeName: string;
  unsent: number;
}

export interface TaskSyncDeps {
  db: Db;
  clock: Clock;
  ids: IdGenerator;
  feed: ChangeFeed;
  publisher: EventPublisher;
  logger: Logger;
  meta: KernelMeta;
  board: TaskBoard;
  directories: Readonly<Record<LinkedSource, Readonly<Record<Transport, SourceDirectory>>>>;
  accounts: {
    get(id: string): SyncAccount | undefined;
    list(): readonly SyncAccount[];
    /** Whether it has a credential for the API (L16 §5.13). */
    hasApi(id: string): boolean;
    /** The name of that credential, never its value. A new one has another name. */
    credential(id: string): string | null;
    /** Throws `integrations.scope_missing` when the credential is known to be unable to write. */
    requireWrite(id: string): void;
  };
  agents: { get(id: string): { name: string; archived: boolean } | undefined };
  /** The time zone of due dates. */
  zone(): string;
  /** `guardrails` kill switch: nothing leaves while it is engaged. */
  stopped(): boolean;
  notify: { removed(tx: WriteTx, link: RemovedLink): void };
}

export interface SyncCtx extends TaskSyncDeps {
  links: LinkStore;
  outbox: Outbox;
  /** Names of labels in the form of the board. */
  normalize(names: readonly string[]): string[];
  /** Something of this account is due. Called after the commit. */
  wake(accountId: string): void;
}

type TaskId = `tsk_${string}`;
type LinkId = `tsl_${string}`;
type RowId = `tso_${string}`;
const about = (row: OutboxRow) => ({
  taskId: row.task_id as TaskId,
  linkId: row.link_id as LinkId,
  outboxId: row.id as RowId,
});

export const announceHeld = (
  ctx: SyncCtx,
  tx: WriteTx,
  row: OutboxRow,
  reason: NonNullable<OutboxRow['hold_reason']> | 'send_failed',
): void =>
  publishEvent(ctx.publisher, tx, 'task.push_pending', 'system', {
    ...about(row),
    field: row.field,
    reason,
  });

export const announceResolved = (
  ctx: SyncCtx,
  tx: WriteTx,
  row: OutboxRow,
  outcome: 'pushed' | 'discarded' | 'replaced',
  expired = false,
  principal: Principal = 'system',
): void =>
  publishEvent(ctx.publisher, tx, 'task.push_resolved', principal, {
    ...about(row),
    outcome,
    expired,
  });

export function announceConflict(
  ctx: SyncCtx,
  tx: WriteTx,
  row: OutboxRow,
  kept: 'upstream' | 'koda' = 'upstream',
): void {
  if (row.field === 'comment') return;
  const { taskId, linkId } = about(row);
  publishEvent(ctx.publisher, tx, 'task.sync_conflict', 'system', {
    taskId,
    linkId,
    field: row.field,
    kept,
  });
}

/** Ends a row. Its history stays in the table until the task or the link goes. */
export function endRow(
  ctx: SyncCtx,
  tx: WriteTx,
  row: OutboxRow,
  state: 'sent' | 'dropped',
  outcome: 'discarded' | 'replaced',
  expired = false,
): void {
  ctx.outbox.change(tx, row.id, {
    state,
    ...(state === 'sent' ? { sent_at: ctx.clock.now(), last_error: null } : {}),
  });
  if (row.state === 'awaiting-user' || expired) announceResolved(ctx, tx, row, outcome, expired);
}

const TOPIC = 'taskSources';

export function linkChanged(
  ctx: SyncCtx,
  tx: WriteTx,
  link: LinkRow,
  op: 'upsert' | 'delete' = 'upsert',
): void {
  ctx.feed.append(tx, [{ topic: TOPIC, entityId: link.id, op }]);
}

/** Moves a link to a state and tells everybody (§4.5). */
export function setLinkState(
  ctx: SyncCtx,
  tx: WriteTx,
  link: LinkRow,
  to: LinkRow['state'],
  reason: PauseReason | null,
  principal: Principal = 'system',
): void {
  if (link.state === to && link.paused_reason === reason) return;
  ctx.links.change(tx, link.id, {
    state: to,
    paused_reason: reason,
    updated_at: ctx.clock.now(),
  });
  linkChanged(ctx, tx, link);
  publishLink(ctx, tx, link, to, reason, principal);
}

export function publishLink(
  ctx: SyncCtx,
  tx: WriteTx,
  link: LinkRow,
  to: LinkRow['state'],
  reason: PauseReason | null,
  principal: Principal,
): void {
  publishEvent(ctx.publisher, tx, 'task_source.changed', principal, {
    linkId: link.id as LinkId,
    source: link.source,
    accountId: link.account_id as `acc_${string}`,
    from: link.state,
    to,
    ...(reason ? { reason } : {}),
  });
}
