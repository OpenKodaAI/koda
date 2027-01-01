import { readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { ProbeRunner } from '../../processes';

export interface RunningProgram {
  /** The path of the program. */
  path: string;
  /** Its arguments. Null: the system does not show them, such as those of another user. */
  command: string | null;
}

/** Null: no such process, or the system does not say. */
export type ProgramOf = (pid: number) => Promise<RunningProgram | null>;

const LOCK = 'SingletonLock';
/** What Chromium leaves beside the lock. Each is a link. */
const LINKS = [LOCK, 'SingletonCookie', 'SingletonSocket'];
const BROWSER =
  /^(?:chrome|chromium|google[ -]chrome|headless_shell|microsoft[ -]edge|msedge)(?:\W|$)/i;

/**
 * Whether a browser has the profile (R4526, R5227). On POSIX, Chromium leaves the link
 * `SingletonLock` to `<host>-<pid>`. The folder belongs to this Core alone, so the lock counts only
 * while a browser runs here with that number and with this folder in its command: after a restart of
 * the computer the number can go to the browser of the person. Any other lock is removed: the host
 * name of a computer can change, and then Chromium refuses the lock of a dead browser for good.
 */
export async function lockedByBrowser(dir: string, programOf: ProgramOf): Promise<boolean> {
  let target: string;
  try {
    target = readlinkSync(join(dir, LOCK));
  } catch {
    return false;
  }
  const pid = Number(target.slice(target.lastIndexOf('-') + 1));
  const program = Number.isSafeInteger(pid) && pid > 0 ? await programOf(pid) : null;
  if (program !== null && BROWSER.test(basename(program.path)) && names(program.command, dir))
    return true;
  for (const name of LINKS) await rm(join(dir, name), { force: true });
  return false;
}

/** An unreadable command says nothing, so the browser may be the one of this folder. */
const names = (command: string | null, dir: string) =>
  command === null || [dir, realOf(dir)].some((path) => holds(command, path));

/** The whole path: `/x/default` is not in `/x/default-2`. */
function holds(command: string, path: string): boolean {
  for (let at = command.indexOf(path); at >= 0; at = command.indexOf(path, at + 1))
    if (/^(?:$|[\0\s"'/])/.test(command.slice(at + path.length))) return true;
  return false;
}

const realOf = (dir: string) => {
  try {
    return realpathSync(dir);
  } catch {
    return dir;
  }
};

/** Windows has no such link. There Chromium holds an open file, which ends with its process. */
export function programOf(platform: NodeJS.Platform, probe: ProbeRunner): ProgramOf {
  const ps = async (column: string, pid: number) => {
    const { exitCode, stdout } = await probe.run(
      '/bin/ps',
      ['-ww', '-o', `${column}=`, '-p', `${pid}`],
      2_000,
    );
    return exitCode === 0 ? stdout.trim() || null : null;
  };
  return async (pid) => {
    if (platform === 'linux') {
      try {
        const path = readlinkSync(`/proc/${pid}/exe`);
        return { path, command: commandOf(pid) };
      } catch {
        return null;
      }
    }
    if (platform !== 'darwin') return null;
    const path = await ps('comm', pid);
    return path === null ? null : { path, command: await ps('args', pid) };
  };
}

function commandOf(pid: number): string | null {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, 'utf8') || null;
  } catch {
    return null;
  }
}
