import { execFileSync } from 'node:child_process';
import { closeSync, constants, openSync, readdirSync, readFileSync } from 'node:fs';
import * as z from 'zod';

/** node-pty keeps the device path of the child's side out of its types. */
const device = z.object({ _pty: z.string().regex(/^\/dev\/(?:pts\/\d+|ttys?\w+)$/) });

/**
 * Keeps the child's side of the terminal open. When its last holder leaves, libuv can report the
 * end of the stream while the kernel still has output to deliver. With the host as a holder, the
 * stream ends 200 ms after the process, when node-pty closes it. Returns the release.
 */
export function holdTerminal(pty: object) {
  const path = device.safeParse(pty).data?._pty;
  let fd: number | undefined;
  try {
    if (path) fd = openSync(path, constants.O_RDWR | constants.O_NOCTTY | constants.O_NONBLOCK);
  } catch {
    // The terminal still works. Only its last output is at risk.
  }
  return () => {
    if (fd !== undefined) closeSync(fd);
    fd = undefined;
  };
}

/** `session` (field 6) of a `/proc/<pid>/stat` line, or null for a process that already ended. */
function linuxSession(pid: string) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    // A command name can hold spaces and parentheses. The fields start after the last one.
    const [state, , , session] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return state === 'Z' || state === 'X' ? null : Number(session);
  } catch {
    return null;
  }
}
function linuxMembers(leader: number) {
  return readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name) && linuxSession(name) === leader)
    .map(Number);
}
function ps(...args: string[]) {
  return execFileSync('/bin/ps', args, {
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
    timeout: 2000,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}
/** macOS prints no session id. Every member of the session still holds its terminal. */
function darwinMembers(leader: number) {
  const tty = ps('-o', 'tty=', '-p', String(leader)).trim();
  if (!/^ttys?\w+$/.test(tty)) return [];
  return ps('-t', tty, '-o', 'pid=').split('\n').map(Number).filter(Boolean);
}
export function sessionMembers(leader: number, platform = process.platform): number[] {
  try {
    if (platform === 'linux') return linuxMembers(leader);
    if (platform === 'darwin') return darwinMembers(leader);
  } catch {
    // The group signal still reaches the shell and its foreground command.
  }
  return [];
}

function end(pid: number) {
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // The process may have ended since it was listed.
  }
}
/**
 * Ends everything started in a terminal. An interactive shell gives each background job its own
 * process group, which a signal to the shell's group does not reach. A program that moved to its
 * own session, such as a tmux server, is not part of the terminal any more.
 */
export function endSession(leader: number) {
  if (process.platform === 'win32') return;
  const ended = new Set([leader]);
  // The second look finds a child started while the first list was read. The leader ends last,
  // because its exit takes the terminal away from the others.
  for (let round = 0; round < 3; round++) {
    const next = sessionMembers(leader).filter((pid) => !ended.has(pid));
    if (!next.length) break;
    for (const pid of next) {
      ended.add(pid);
      end(pid);
    }
  }
  end(-leader);
}
