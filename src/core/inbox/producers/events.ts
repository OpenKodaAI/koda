import type { EventName } from '@koda/contracts/events';
import type { StoredEvent } from '../../db';

/** The stored events the inbox consumers read (L18 §2.5, L25 §3.4). */

export const CONSUMED_EVENTS = [
  'integration.account_expired',
  'integration.account_error',
  'mcp.auth_required',
  'mcp.server_failed',
  'mcp.runtime_failed',
  'approval.requested',
  'approval.resolved',
  'approval.expired',
  'run.queued',
  'run.started',
  'run.held',
  'run.waiting',
  'run.resumed',
  'run.paused',
  'run.completed',
  'run.failed',
  'run.cancelled',
  'run.interrupted',
] as const satisfies readonly EventName[];

/** What both the items and the needs-you rows of held pushes follow (L17 §4.6). */
export const PUSH_EVENTS = [
  'task.push_pending',
  'task.push_resolved',
] as const satisfies readonly EventName[];

/** What only makes, or closes, an item (L25 §5.2): tasks, workers, rules, mentions and drops. */
export const WORK_EVENTS = [
  'task.commented',
  'rule.pending_confirmation',
  'rule.updated',
  'rule.deleted',
  'task.assigned',
  'task.routing_failed',
  'task.sync_conflict',
  'task_source.changed',
  'worker.failed',
  'worker.finished',
  'automation.run_skipped',
  'bridge.message_dropped',
  'integration.events_failing',
  'event_subscription.changed',
] as const satisfies readonly EventName[];

/** What only tells: budgets, plan limits, default models and skills (L25 §5.2, R4664). */
export const NOTICE_EVENTS = [
  'budget.warned',
  'budget.exceeded',
  'usage_alert.triggered',
  'provider.defaults_changed',
  'skill.external_edit_detected',
] as const satisfies readonly EventName[];

/** What Koda keeps in order by itself: storage, indexes, keys and worktrees (L25 §5.2, R4722). */
export const UPKEEP_EVENTS = [
  'provider.credential_failed',
  'knowledge.index_failed',
  'knowledge.budget_paused',
  'embedding.space_paused',
  'agent.storage_status_changed',
  'agent.output_dir_unavailable',
  'storage.disk_low',
  'storage.disk_recovered',
  'storage.integrity_failed',
  'storage.backup_failed',
  'storage.backup_created',
  'storage.imported',
  'row_mac.invalid',
  'worktree.setup_failed',
  'worktree.cleanup_scheduled',
] as const satisfies readonly EventName[];

/** Pull requests (L25 §5.2, R4723). */
export const PULL_EVENTS = [
  'pr.review_requested',
  'pr.review_submitted',
  'pr.merged',
  'pr.closed',
] as const satisfies readonly EventName[];

/** What takes a page away, and with it the items that open it (L25 §5.6, R4719). */
export const ENDED_EVENTS = [
  'conversation.deleted',
  'agent.deleted',
  'automation.deleted',
  'repo.removed',
] as const satisfies readonly EventName[];

/** What a host asks of the user (L24b §3.3). */
export const HOST_EVENTS = [
  'host.connected',
  'host.disconnected',
  'host.key_mismatch',
  'host.archived',
  'host.vault_orphan_deleted',
  'host.automation_install_changed',
  'host.mirror_state_changed',
  'automation.host_runs_synced',
  'integration.host_grant_changed',
  'usage.mirror_flagged',
] as const;

/** What a host kept for the desktop, and a person has to decide about (L25 §5.13). */
export const DEFERRED_EVENTS = [
  'host.deferred_needs_user',
  'host.deferred_resolved',
  'worker.deferred_waiting',
] as const satisfies readonly EventName[];

/** Computer use (L25 §5.2, R4828, R4829): a permission that is missing, and the end of a take-over. */
export const COMPUTER_EVENTS = [
  'computer.permission_missing',
  'computer.takeover_ended',
  'computer.session_ended',
] as const satisfies readonly EventName[];

/** Everything the `inbox` consumer reads. */
export const INBOX_EVENTS = [
  ...CONSUMED_EVENTS,
  ...PUSH_EVENTS,
  ...WORK_EVENTS,
  ...NOTICE_EVENTS,
  ...UPKEEP_EVENTS,
  ...PULL_EVENTS,
  ...COMPUTER_EVENTS,
  ...ENDED_EVENTS,
  ...HOST_EVENTS,
  ...DEFERRED_EVENTS,
] as const;

export type ConsumedName = (typeof INBOX_EVENTS)[number];

export type ConsumedEvent = StoredEvent<ConsumedName>;
