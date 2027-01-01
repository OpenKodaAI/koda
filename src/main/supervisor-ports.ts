import type { Activity, CoreToMainMethod, MainToCoreMessage } from '@koda/contracts/host-bridge';
import type { CorePortMessage } from '@koda/contracts/desktop-ipc';
import type { KodaErrorData } from '@koda/contracts/errors';
import type { MainClock } from './crash-history';

/** The supervisor's states and the ports it is driven through (L01 §4.1). */
export type SupervisorState =
  | 'idle'
  | 'starting'
  | 'running'
  | 'backoff'
  | 'safe-starting'
  | 'safe-running'
  | 'failed'
  | 'stopping'
  | 'stopped'
  | 'blocked';

/** Mirrors the Core's `EXIT_CODES` (main cannot import the Core). */
export const CORE_EXIT = { usage: 2, restartNormally: 75, wentBack: 76 } as const;
/** A Core that is not yet `ready` gets this long to honour `prepareShutdown` (L01 §4.1). */
export const UNREADY_STOP_MS = 3_000;
/** `fatal` codes that cannot succeed on a retry (L01 §4.1). */
export const FAILED_CODES = new Set([
  'db.newer_than_app',
  'db.migration_failed',
  'db.corrupt',
  'core.invalid_config',
  'db.sqlite_too_old',
]);

/** A choice of the native "Koda could not start" dialog (L01 §6). */
export type FailedChoice = 'restart' | 'restore' | 'go-back' | 'open-logs' | 'quit';

/** `fatal` codes a restored backup can fix: the data, not the binary or the config, is at fault. */
const RESTORABLE_CODES = new Set(['db.migration_failed', 'db.corrupt']);

/**
 * The buttons of the `failed` dialog, in order (L01 §6): Restart, Restore backup, Open logs, Quit.
 * Restart is left out for a `fatal` code in `FAILED_CODES`: it cannot succeed on a retry. Restore
 * backup is left out where a backup cannot help (`db.newer_than_app`, `core.invalid_config`,
 * `db.sqlite_too_old`). `undefined` = the Core exited with no `fatal`. "Go back" is there when a copy
 * from before the last update is (L29 §5.5).
 */
export function failedChoices(code: string | undefined, canGoBack = false): FailedChoice[] {
  const back: FailedChoice[] = canGoBack && code !== 'core.invalid_config' ? ['go-back'] : [];
  if (code === undefined || !FAILED_CODES.has(code)) {
    return ['restart', ...back, 'restore', 'open-logs', 'quit'];
  }
  const restore: FailedChoice[] = RESTORABLE_CODES.has(code) ? ['restore'] : [];
  return [...back, ...restore, 'open-logs', 'quit'];
}

export interface CoreChild<P> {
  readonly pid: number | undefined;
  post(message: MainToCoreMessage, transfer?: P[]): void;
  /** SIGKILL. */
  kill(): void;
}

export interface ChildEvents {
  message(raw: unknown): void;
  exit(code: number | null): void;
}

export interface ClientTarget<P> {
  readonly id: number;
  /** Main itself asks, for `--prepare-removal`: no person sees a window (L01 §3.6). */
  readonly windowless?: true;
  deliver(port: P, meta: CorePortMessage): void;
  isGone(): boolean;
}

export interface SupervisorUi {
  /** "Updating your data…" from the first `boot.progress` until `ready` or exit. */
  updating(show: boolean): void;
  failed(error: KodaErrorData | undefined): void;
  blocked(holder: { pid: number; kind: string }): void;
}

export interface SupervisorDeps<P> {
  clock: MainClock;
  spawn(args: { coreEpoch: number; safeMode: boolean }, events: ChildEvents): CoreChild<P>;
  channel(): { core: P; client: P };
  handleCall(method: CoreToMainMethod, params: unknown): Promise<unknown>;
  ui: SupervisorUi;
  log(message: string): void;
  newClientId(): string;
  /** A missing activity signals Core exit so main releases its native resources. */
  onActivity?(activity: Activity | undefined): void;
  /** main's bridge-internal `system` client (L01 §3.6); `undefined` when the Core is gone. */
  onSystemPort?(port: P | undefined): void;
  /**
   * The Core exited, for whatever reason (L01 §3.6). The next one starts after this: a key that
   * the driver held has to be up again.
   */
  onGone?(): Promise<void> | undefined;
  /** The Core exited without being asked to (L01 §2 `crash/core-<ts>.json`). */
  onCrash?(info: { code: number | null; state: SupervisorState }): void;
  /** The Core put the data of the earlier version in place and ended (exit code 76, L29 §5.5). */
  onWentBack?(): void;
  /** The one Core of `--prepare-removal` (L01 §3.6): when it ends, none follows it. */
  once?: true | undefined;
}
