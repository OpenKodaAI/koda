import {
  KodaError,
  isKodaError,
  type KodaErrorCode,
  type KodaErrorOptions,
} from '@koda/contracts/errors';

export { KodaError, isKodaError };
export type { KodaErrorCode, KodaErrorOptions };

/** Shorthand for `new KodaError(code, options)`. */
export function kodaError(code: KodaErrorCode, options?: KodaErrorOptions): KodaError {
  return new KodaError(code, options);
}

/** The driver met a page of the database that is damaged, or a file that is none. */
const DAMAGED = /^SQLITE_(?:CORRUPT|NOTADB)/;

/**
 * Wraps anything thrown inside the Core into a `KodaError`. Non-Koda errors become `core.internal`,
 * and a damaged database `db.corrupt` (L02 §3.1). Their text goes to `detail` (developer-only) and the
 * original is kept for logs.
 */
export function asKodaError(error: unknown): KodaError {
  if (isKodaError(error)) return error;
  const detail = error instanceof Error ? error.message : String(error);
  const { code } = (error ?? {}) as { code?: unknown };
  const damaged = typeof code === 'string' && DAMAGED.test(code);
  return new KodaError(damaged ? 'db.corrupt' : 'core.internal', { detail });
}

/** `detail` of a `net.unreachable` that a server caused by its answer. */
export const answered = (status: number) => `status ${status}`;

/**
 * Whether this machine had no way to reach anything: DNS, connect or TLS (L22 §2.1, `network_error`).
 * A server that answered and one that was too slow show the opposite.
 */
export function isOffline(error: KodaError): boolean {
  if (error.code === 'net.unreachable') return !error.detail?.startsWith('status ');
  return (
    error.code === 'provider.unreachable' ||
    (error.code === 'net.timeout' && error.detail === 'connect')
  );
}

/** Process exit codes of the Core (L01 §5.13). */
export const EXIT_CODES = {
  clean: 0,
  usage: 2,
  datadirLocked: 3,
  dbNewerThanApp: 4,
  migrationFailed: 5,
  internal: 70,
  /**
   * Not a failure: the Core drained and asks its supervisor to start it again normally
   * (`system.leaveSafeMode`, L01 §4.1 `safe-running` → `starting`). Main resets the crash history.
   */
  restartNormally: 75,
  /**
   * Not a failure: "Go back" put the database of an older version in place, and this version would
   * change it again (L29 §5.5). Main opens the download page of that version and quits.
   */
  wentBack: 76,
} as const;

/** Ends this process with `EXIT_CODES.wentBack`. Nobody shows it as a failure. */
export class WentBack extends KodaError {
  constructor() {
    super('core.shutting_down', { detail: 'the database of an earlier version is in place' });
  }
}

export function exitCodeFor(error: KodaError): number {
  if (error instanceof WentBack) return EXIT_CODES.wentBack;
  switch (error.code) {
    case 'core.invalid_config':
      return EXIT_CODES.usage;
    case 'core.datadir_locked':
      return EXIT_CODES.datadirLocked;
    case 'db.newer_than_app':
      return EXIT_CODES.dbNewerThanApp;
    case 'db.migration_failed':
    case 'db.migration_tampered':
    case 'storage.disk_full':
      return EXIT_CODES.migrationFailed;
    default:
      return EXIT_CODES.internal;
  }
}
