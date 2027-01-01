import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import type { ProcessProbe } from '../tree-ports';
import { selectTree, type TableRow } from './select';

/**
 * The process table from `/proc` (L22 §5.3). A synchronous read of such a file costs a quarter of
 * an asynchronous one, so a pass reads in short slices and gives the loop back between them.
 */

const SLICE = 64;
const AT_PAGESZ = 6n;
const AT_CLKTCK = 17n;

/** Page size and clock ticks per second, as the kernel tells each process. */
function units(root: string): { page: number; ticks: number } {
  const found = { page: 4_096, ticks: 100 };
  try {
    const aux = readFileSync(join(root, 'self', 'auxv'));
    for (let at = 0; at + 16 <= aux.length; at += 16) {
      const value = Number(aux.readBigUInt64LE(at + 8));
      if (aux.readBigUInt64LE(at) === AT_PAGESZ) found.page = value;
      if (aux.readBigUInt64LE(at) === AT_CLKTCK) found.ticks = value;
    }
  } catch {
    // A sandbox can hide it. These are the values of nearly every machine.
  }
  return found;
}

/** Null: the process ended while the pass was running. */
function readRow(root: string, pid: number, ticks: number) {
  let stat: string;
  try {
    stat = readFileSync(join(root, String(pid), 'stat'), 'utf8');
  } catch {
    return null;
  }
  // The name can hold spaces and parentheses. The fields start after the last one.
  const end = stat.lastIndexOf(')');
  const field = stat.slice(end + 2).split(' ');
  const [parentPid, user, system, startedAt] = [1, 11, 12, 19].map((i) => Number(field[i]));
  if (![parentPid, user, system, startedAt].every(Number.isFinite)) return null;
  return {
    pid,
    parentPid: parentPid ?? 0,
    bytes: 0,
    cpuMs: (((user ?? 0) + (system ?? 0)) * 1_000) / ticks,
    name: stat.slice(stat.indexOf('(') + 1, end),
    startedAt: startedAt ?? null,
  } satisfies TableRow;
}

/** The kernel keeps a rougher count of the memory in `stat`, so `statm` has the number to show. */
function residentPages(root: string, pid: number): number {
  try {
    return Number(readFileSync(join(root, String(pid), 'statm'), 'latin1').split(' ')[1]);
  } catch {
    return Number.NaN;
  }
}

export function linuxProbe(root = '/proc'): ProcessProbe {
  let known: ReturnType<typeof units> | undefined;
  return {
    open: () => Promise.resolve(),
    async tree(roots, signal) {
      const { page, ticks } = (known ??= units(root));
      const pids = readdirSync(root).filter((name) => /^\d+$/.test(name));
      const rows: TableRow[] = [];
      for (let at = 0; at < pids.length; at += SLICE) {
        if (at > 0) await yieldTurn();
        signal.throwIfAborted();
        for (const pid of pids.slice(at, at + SLICE)) {
          const row = readRow(root, Number(pid), ticks);
          if (row) rows.push(row);
        }
      }
      // Most processes of a computer are not Koda's, and those need no second file.
      return selectTree(rows, roots).flatMap((row) => {
        const bytes = residentPages(root, row.pid) * page;
        return Number.isFinite(bytes) ? [{ ...row, bytes }] : [];
      });
    },
    close: () => undefined,
  };
}
