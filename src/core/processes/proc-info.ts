import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import type { ProcInfo } from './ports';

/**
 * OS facts about a pid (L06 §2.6 `proc_start_time`, §6.1 step 1). `m3-verify` per OS, evidence in
 * docs/testing/verify-log.md:
 * - Linux: field 22 of `/proc/<pid>/stat` (`starttime`, clock ticks since boot), parsed after the
 *   last `)` so a command name holding spaces or parentheses cannot shift the fields.
 * - macOS: `ps -o lstart= -p <pid>` in UTC and the C locale (the start to the second), as epoch
 *   seconds (`parseLstart`). FreeBSD, OpenBSD and NetBSD, where the `portable` Core runs (L24b
 *   §5.29), have the same word. A `ps` that answers in another form gives `null`.
 * - Windows: none (`null`); the old Core's children die with its Job Object (L06 §6.1).
 */
export function createProcInfo(platform: NodeJS.Platform = process.platform): ProcInfo {
  return {
    ...(platform === 'linux' ? { detachedChildren: linuxDetachedChildren } : {}),
    startTime(pid) {
      if (platform === 'linux') return linuxStartTime(pid);
      return platform === 'win32' ? null : psStartTime(pid);
    },
    groupAlive(pgid) {
      if (platform === 'win32') return signalZero(pgid);
      if (!signalZero(-pgid)) return false;
      // A zombie still answers `kill(-pgid, 0)`; on Linux a group of zombies only is gone.
      return platform === 'linux' ? linuxGroupHasLiveMember(pgid) : true;
    },
    pidAlive(pid) {
      return signalZero(pid);
    },
  };
}

/** `kill(target, 0)`: alive unless the OS says no such process (`EPERM` means alive). */
function signalZero(target: number): boolean {
  try {
    process.kill(target, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function parseLinuxStat(stat: string): number | null {
  const close = stat.lastIndexOf(')');
  if (close < 0) return null;
  // Fields after the command start at field 3 (`state`); `starttime` is field 22.
  const fields = stat
    .slice(close + 2)
    .trim()
    .split(/\s+/);
  const value = Number(fields[22 - 3]);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** `state` (field 3) and `pgrp` (field 5) of a `/proc/<pid>/stat` line. */
export function parseLinuxStateAndGroup(stat: string): { state: string; pgrp: number } | null {
  const close = stat.lastIndexOf(')');
  if (close < 0) return null;
  const fields = stat
    .slice(close + 2)
    .trim()
    .split(/\s+/);
  const pgrp = Number(fields[5 - 3]);
  const state = fields[0];
  return state && Number.isSafeInteger(pgrp) ? { state, pgrp } : null;
}

interface LinuxProcess {
  pid: number;
  parent: number;
  pgrp: number;
  start: number;
}

function linuxProcess(pid: number): LinuxProcess | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const group = parseLinuxStateAndGroup(stat);
    const start = parseLinuxStat(stat);
    if (!group || start === null || group.state === 'Z' || group.state === 'X') return null;
    const parent = Number(stat.slice(stat.lastIndexOf(')') + 2).split(/\s+/)[1]);
    return { pid, parent, start, pgrp: group.pgrp };
  } catch {
    return null;
  }
}

function linuxProcesses() {
  const entries = readdirSync('/proc').filter((name) => /^\d+$/.test(name));
  return entries.map((name) => linuxProcess(Number(name))).filter((info) => info !== null);
}

function linuxGroupHasLiveMember(pgid: number): boolean {
  try {
    return linuxProcesses().some((info) => info.pgrp === pgid);
  } catch {
    return true;
  }
}

/** A separate session no longer receives kill(-pgid). Parent links disappear at the first TERM. */
function linuxDetachedChildren(pgid: number): () => readonly number[] {
  let rows: ReturnType<typeof linuxProcesses>;
  try {
    rows = linuxProcesses();
  } catch {
    return () => [];
  }
  return trackLinuxChildren(pgid, rows, linuxProcess);
}

export function trackLinuxChildren(
  pgid: number,
  rows: readonly LinuxProcess[],
  current: (pid: number) => LinuxProcess | null,
): () => readonly number[] {
  const children = new Map<number, LinuxProcess[]>();
  const members = new Set<number>();
  for (const row of rows) {
    if (row.pgrp === pgid) members.add(row.pid);
    const siblings = children.get(row.parent) ?? [];
    siblings.push(row);
    children.set(row.parent, siblings);
  }
  // A member may create a session between the snapshot and escalation.
  const owned = rows.filter((row) => row.pgrp === pgid && row.pid !== pgid && row.pid > 1);
  for (const parent of members) {
    for (const child of children.get(parent) ?? []) {
      if (members.has(child.pid) || child.pid <= 1) continue;
      members.add(child.pid);
      owned.push(child);
    }
  }
  return () =>
    owned.flatMap(({ pid, start }) => {
      const row = current(pid);
      return row && row.start === start && row.pgrp !== pgid ? [pid] : [];
    });
}

function linuxStartTime(pid: number): number | null {
  try {
    return parseLinuxStat(readFileSync(`/proc/${pid}/stat`, 'utf8'));
  } catch {
    return null;
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * `ps -o lstart=` as epoch seconds. `ps` runs with `TZ=UTC0` and `LC_ALL=C`, so the text is the
 * C-locale `ctime` form in UTC (`Sat Dec 12 04:19:03 2026`, the day space-padded); it is read
 * field by field, never through `Date.parse`, so neither the Core's time zone nor a DST change
 * between two boots moves the value the reaper compares (L06 §6.1 step 1).
 */
export function parseLstart(text: string): number | null {
  const match =
    /^[A-Z][a-z]{2}\s+([A-Z][a-z]{2})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+(\d{4})$/.exec(
      text.trim(),
    );
  if (!match) return null;
  const month = MONTHS.indexOf(match[1] ?? '');
  const [day, hour, minute, second, year] = [2, 3, 4, 5, 6].map((i) => Number(match[i]));
  if (month < 0 || day === undefined || year === undefined) return null;
  if (hour === undefined || minute === undefined || second === undefined) return null;
  if (day < 1 || day > 31 || hour > 23 || minute > 59 || second > 60) return null;
  return Math.floor(Date.UTC(year, month, day, hour, minute, second) / 1000);
}

function psStartTime(pid: number): number | null {
  try {
    const out = execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], {
      encoding: 'utf8',
      env: { PATH: '/usr/bin:/bin', LC_ALL: 'C', TZ: 'UTC0' },
      timeout: 2_000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return parseLstart(out);
  } catch {
    return null;
  }
}
