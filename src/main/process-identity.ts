import { execFile } from 'node:child_process';

/** What `koda.lock.json` says about the Core holding a data dir (L01 §2). */
export interface LockHolder {
  pid: unknown;
  startedAt: unknown;
  kind: unknown;
}

/** Reads a live process's start time (epoch ms) and command line; `undefined` = unknown/gone. */
export interface ProcessProbe {
  startTime(pid: number): Promise<number | undefined>;
  commandLine(pid: number): Promise<string | undefined>;
}

/** `ps -o lstart` has a resolution of one second. */
const START_RESOLUTION_MS = 1_000;
/** The Core writes the lock within its boot (≤ 400 ms p95, L01 §5.2); allow a slow start. */
const LOCK_WRITTEN_WITHIN_MS = 120_000;
/** The headless Core's entry: `koda-core` when installed, `core-cli.js` from a build. */
const HEADLESS_COMMAND = /(^|[\s/\\])(koda-core|core-cli\.js)(\s|$)/;

/**
 * True only when `pid` is still the headless Core that wrote `holder` (L01 §5.1, AC 34): the lock
 * names that pid with kind `headless`, the process now running under that pid started no later
 * than the lock was written and at most two minutes before, and its command line is the headless
 * Core's. Anything unknown is false, so "Stop koda-core" never signals a process that took over
 * a reused pid.
 */
export async function isHeadlessCoreHolder(
  holder: LockHolder,
  pid: number,
  probe: ProcessProbe,
): Promise<boolean> {
  if (holder.pid !== pid || holder.kind !== 'headless' || typeof holder.startedAt !== 'string') {
    return false;
  }
  const lockAt = Date.parse(holder.startedAt);
  if (!Number.isFinite(lockAt) || !Number.isInteger(pid) || pid <= 0) return false;
  const [started, command] = await Promise.all([probe.startTime(pid), probe.commandLine(pid)]);
  if (started === undefined || command === undefined) return false;
  if (started > lockAt + START_RESOLUTION_MS) return false;
  if (started < lockAt - LOCK_WRITTEN_WITHIN_MS - START_RESOLUTION_MS) return false;
  return HEADLESS_COMMAND.test(command);
}

type Run = (file: string, args: string[]) => Promise<string | undefined>;

const runPs: Run = (file, args) =>
  new Promise((resolve) => {
    // Only a system ps may attest a pid. Its lstart must use the same timezone as Date.parse.
    const env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
    const tz = process.env['TZ'];
    if (tz !== undefined) env['TZ'] = tz;
    execFile(file, args, { timeout: 2_000, env, windowsHide: true }, (error, stdout) =>
      resolve(error ? undefined : stdout.trim() || undefined),
    );
  });

/** The POSIX probe: `ps -o lstart=` (local time, C locale) and `ps -o args=`. */
export function psProbe(run: Run = runPs): ProcessProbe {
  return {
    async startTime(pid) {
      const text = await run('ps', ['-o', 'lstart=', '-p', String(pid)]);
      if (text === undefined) return undefined;
      const at = Date.parse(text);
      return Number.isFinite(at) ? at : undefined;
    },
    commandLine: (pid) => run('ps', ['-o', 'args=', '-p', String(pid)]),
  };
}
