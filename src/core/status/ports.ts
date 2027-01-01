import type { BridgeResult } from '@koda/contracts/host-bridge';
import type { SYNC_JOB_KINDS } from '@koda/contracts/entities/status';
import type { TodayUsage } from '@koda/contracts/entities/usage';
import type { StatusSnapshotEntity, StatusWatchItem } from '@koda/contracts/entities/status';
import type { KeyText } from '@koda/contracts/text';

/**
 * Ports of the status module (L22 §3.1). Frozen at the M3 contract freeze as the name and the
 * methods below; L adds methods but does not rename or remove what other packages consume.
 */

// ---------------------------------------------------------------------------------------------
// Offered

export interface StatusStream {
  snapshot(): StatusSnapshotEntity;
  /** Full item first, then patches; `unsubscribe` ends it. */
  subscribe(onItem: (item: StatusWatchItem) => void): { unsubscribe(): void };
}

// ---------------------------------------------------------------------------------------------
// Consumed (implemented in `core/api/compose/live.ts` over S, A, P, L21 and the inbox)

/** A run in state `running` (L22 §5.1 `running[]`). `startedAt` is the run's `started_at` in ms. */
export interface RunningRun {
  agentId: string;
  runId: string;
  sessionId: string;
  conversationId: string;
  startedAt: number;
  activity: KeyText;
}

export interface RunningRuns {
  running(): RunningRun[];
}

/** L25's `needsYou.count` (package A). */
export interface NeedsYouCount {
  count(): number;
}

/** L25 `inbox.counts` unread, not snoozed. */
export interface InboxUnread {
  unread(): number;
}

/** L21 `usage.today`. */
export interface TodayUsageSource {
  today(): TodayUsage;
  /** When the local day ends (UTC ms); absent = no rollover timer. */
  dayEndsAt?(): number;
}

/** L09 §5.16, read at every assembly. */
export interface KillSwitchView {
  isEngaged(): boolean;
}

/** The local sandbox status (P); `null` before it has been probed. */
export interface SandboxView {
  local(): { target: string; status: string } | null;
}

// ---------------------------------------------------------------------------------------------
// Consumed from M8

export type SyncJobKind = (typeof SYNC_JOB_KINDS)[number];

/**
 * One of the five modules that write `sync_jobs` (L22 §4.2). Status reads the rows and never writes
 * one. The owner starts its own work, in the lanes and with the limits it already has.
 */
export interface SyncOwner {
  readonly kind: SyncJobKind;
  /**
   * Starts every job, or only those whose `sync_jobs.id` is in `ids`. A job that is running counts
   * and does not start twice.
   */
  runNow(ids?: readonly string[]): { started: number };
}

/** What the bar shows of the worktree on screen (L22 §5.2). Null: there is no such worktree. */
export interface FocusedCode {
  /** The worktree of a code conversation. Null: it has none. */
  ofConversation(conversationId: string): string | null;
  /** Follows its head while a window shows it. Returns the way to stop. */
  follow(worktreeId: string): () => void;
  worktree(id: string): {
    worktreeId: string;
    /** The branch, or the short commit when no branch is checked out. */
    branch: string;
    /** Absent when the repository has no forge or the commit has no checks. */
    ci?: 'passing' | 'failing' | 'pending' | 'unknown';
  } | null;
  /** Called after a change of head or checks of any worktree. Returns the way to stop. */
  onChanged(listener: () => void): () => void;
}

/**
 * The `os.appMetrics` bridge. Null: no main process runs this Core, so its own tree is all there is.
 * A main process that does not answer is an error, because the sum would be too small.
 */
export interface AppMetrics {
  read(signal: AbortSignal): Promise<BridgeResult<'os.appMetrics'> | null>;
}

/** The limits of each connection for the chips (L22 §5.5). */
export interface UsageChips {
  chips(now: number): StatusSnapshotEntity['usage'];
}
