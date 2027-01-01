import { BASE_ENV, PLATFORM_ENV } from '@koda/contracts/security/child-env';
import type { ProcessOwner } from '@koda/contracts/entities/session';
import { KodaError, type Clock } from '../../kernel';
import type { HostCommand, HostDriver, HostIdentity } from '../../hosts';
import type { ProcessEgress, ProcessHandle, SpawnOpts } from '../ports';

/** What the processes of a host need from the rest of the Core (L24b §5.6). */

/** One process of a host in the table of all processes (L06 §2.6). */
export interface HostProcessRow {
  id: string;
  owner: ProcessOwner;
  runId: string | null;
  stepId: string | null;
  identity: HostIdentity;
  argv: readonly string[];
}

/** What goes around one command: its sandbox, its way out and the look at what it did (L09 §5.10). */
export interface HostAround {
  command: HostCommand;
  egress: ProcessEgress | null;
  /** The host is back, and the output is about to be read again. */
  again(driver: HostDriver): Promise<void>;
  /**
   * Before the caller hears of the end. What is done is not done again, so a call that lost the host
   * is repeated with the next driver. Without one only this computer puts its part away.
   */
  after(driver: HostDriver | null, exitCode: number | null): Promise<void>;
}

export interface HostProcessEnv {
  clock: Clock;
  driver(signal?: AbortSignal): Promise<HostDriver>;
  /**
   * The driver of the connection after the one that was lost. The host is wanted for as long as
   * somebody waits here. Rejects when the signal ends the wait or nobody will reach the host again.
   */
  next(lost: HostDriver, signal: AbortSignal): Promise<HostDriver>;
  /** The driver of the connection that is up, now or later. Nobody connects for this alone. */
  whenUp(signal: AbortSignal): Promise<HostDriver>;
  /** A file beside the user's own that a lost link kept from its name. The next link removes it. */
  remains?(path: string): void;
  /** The variables of the host's own settings, each secret looked up for this one command. */
  variables(): Promise<Readonly<Record<string, string>>>;
  /** Null for a command that stays as it is. Without this no command can be confined. */
  around?(call: {
    id: string;
    command: HostCommand;
    opts: SpawnOpts;
    driver: HostDriver;
  }): Promise<HostAround | null>;
  rows: {
    newId(): string;
    /** A command is on its way. Whatever the next connection finds of it has somebody here. */
    expected(id: string): void;
    started(row: HostProcessRow): void;
    ended(id: string, exitCode: number | null): void;
    /** Nobody waits for it any more. What is left of it ends with the next connection. */
    left(id: string): void;
  };
  /** Writes the row of the audit log. Absent for Koda's own work (L24b §5.9). */
  audit?(entry: {
    runId: string | null;
    argv: readonly string[];
    cwd: string;
    exitCode: number | null;
    durationMs: number;
  }): void;
}

/** What tells about the messages and the terminal of the reader, and not about this computer. */
const KEPT = new Set(['LC_ALL', 'TERM', 'COLORTERM', 'NO_COLOR', 'FORCE_COLOR']);
const OURS = new Set(
  [...BASE_ENV, ...Object.values(PLATFORM_ENV).flat(), 'SSH_AUTH_SOCK', 'GNUPGHOME'].filter(
    (name) => !KEPT.has(name),
  ),
);

/** A path, a language or an account of this computer means nothing on the host. */
export function forHost(env: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !OURS.has(name)));
}

/** The command of a call, with the settings of the host below what the caller gives. */
export async function commandOf(
  env: HostProcessEnv,
  argv: readonly string[],
  opts: SpawnOpts,
): Promise<HostCommand> {
  return {
    argv,
    cwd: opts.cwd,
    env: { ...(await env.variables()), ...forHost(opts.env) },
    ...(opts.forwardAgent ? { agent: true } : {}),
  };
}

const settled = () => Promise.resolve();

/** The command with what goes around it, on its host. */
export async function around(
  env: HostProcessEnv,
  id: string,
  argv: readonly string[],
  opts: SpawnOpts,
): Promise<HostAround & { driver: HostDriver }> {
  const command = await commandOf(env, argv, opts);
  const driver = await env.driver(opts.signal);
  const found = await env.around?.({ id, command, opts, driver });
  if (found) return { ...found, driver };
  if (opts.sandboxed)
    throw new KodaError('guardrail.denied', { params: { reason: 'sandbox_unavailable' } });
  return { command, egress: null, again: settled, after: settled, driver };
}

/** A command that did not start leaves nothing behind. */
export const unbegun = (
  { after, driver }: Pick<HostAround, 'after'> & { driver: HostDriver },
  id: string,
): Promise<void> =>
  after(driver, null)
    .catch(() => undefined)
    .then(() => driver.discard([id]))
    .catch(() => undefined);

/** The first error is the one that counts. */
export async function begun<T>(
  box: Pick<HostAround, 'after'> & { driver: HostDriver },
  id: string,
  starting: Promise<T>,
): Promise<T> {
  try {
    return await starting;
  } catch (error) {
    await unbegun(box, id);
    throw error;
  }
}

export type Exit = Awaited<ProcessHandle['exited']>;

/** The row of a process and its entry in the log, once for its start and once for its end. */
export function record(
  env: HostProcessEnv,
  id: string,
  argv: readonly string[],
  opts: SpawnOpts,
  identity?: HostIdentity,
) {
  const { owner = 'tool', runId = null, stepId = null, cwd } = opts;
  const began = env.clock.now();
  const start = (at: HostIdentity) =>
    env.rows.started({ id, owner, runId, stepId, identity: at, argv });
  if (identity) start(identity);
  let audited = false;
  const audit = (exitCode: number | null) => {
    if (audited) return;
    audited = true;
    env.audit?.({ runId, argv, cwd, exitCode, durationMs: Math.max(0, env.clock.now() - began) });
  };
  return {
    /** The host said who it is, for a row that began without that. */
    began: start,
    /** The caller has its answer. The process may be there until the host is back. */
    left() {
      env.rows.left(id);
      audit(null);
    },
    ended(exitCode: number | null) {
      env.rows.ended(id, exitCode);
      audit(exitCode);
    },
  };
}
