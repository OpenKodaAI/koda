import type { KodaErrorData } from '../errors';
import type { ISODate } from './common';

/** What the interface shows of updates, diagnostics and removal (L27 §3, L29 §3). Zod-free. */

export const UPDATE_MODES = ['install', 'notify'] as const;
/** `install`: Koda replaces itself. `notify`: a person downloads it from the release page. */
export type UpdateMode = (typeof UPDATE_MODES)[number];

interface UpdateNotes {
  mode: UpdateMode;
  /** The feed is genuine and more than 45 days old (L29 §5.5). */
  stale?: boolean;
  /** The version that somebody went back from. The feed still has it, and Koda does not offer it. */
  rolledBack?: string;
}
/** L29 §4.1. */
export type UpdateState =
  | (UpdateNotes & { state: 'idle' | 'checking' | 'up-to-date'; checkedAt?: ISODate })
  | (UpdateNotes & {
      state: 'available';
      version: string;
      notesUrl: string;
      pageUrl: string;
      sizeBytes?: number;
    })
  | (UpdateNotes & { state: 'downloading'; mode: 'install'; version: string; pct: number })
  | (UpdateNotes & { state: 'ready'; mode: 'install'; version: string })
  | (UpdateNotes & { state: 'error'; error: KodaErrorData })
  | { state: 'off'; reason: 'dev-build' };

/** What "Go back" would do (L29 §5.5). The version, and what is lost since the update. */
export interface UpdateRecovery {
  /** The version that a person would leave. */
  version: string;
  previousVersion: string;
  /** When the backup was made: everything written later is lost. */
  updatedAt: ISODate;
  backupBytes: number;
}

/** One second of the Core (L27 §2). */
export interface PerfSample {
  at: ISODate;
  eventLoopP99Ms: number;
  eventLoopMaxMs: number;
  cpuPct: number;
  rssBytes: number;
  heapUsedBytes: number;
  dbWriteMaxMs: number;
  dbStatementsSlow: number;
}
export interface SlowOperation {
  at: ISODate;
  kind: 'sql' | 'rpc' | 'task';
  /** SQL has its first 200 characters and never a parameter. */
  name: string;
  ms: number;
}

export interface CrashUploadStatus {
  enabled: boolean;
  endpointHost?: string;
  /** Reports that wait to be sent. */
  queued: number;
  lastSentAt?: ISODate;
  /** The last answer was a refusal. `null`: there was no answer. */
  lastError?: { status: number | null };
}

/** `app.prepareRemoval` (L29 §5.11), in the order in which they run. */
export const REMOVAL_STEPS = ['wake-timers', 'login-item', 'hosts', 'secrets', 'data'] as const;
export type RemovalStep = (typeof REMOVAL_STEPS)[number];
