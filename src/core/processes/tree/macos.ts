import { KodaError } from '../../kernel';
import type { ProbeRunner } from '../ports';
import type { ProcessProbe } from '../tree-ports';
import { selectTree, type TableRow } from './select';

/** The process table from one `ps` (L22 §5.3). `ucomm` is the executable without its path. */

const PS = '/bin/ps';
const TIMEOUT_MS = 2_000;
const MAX_BYTES = 1_024 * 1_024;
const LINE = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)\s+(.*\S)\s*$/;

export function parsePs(text: string): TableRow[] {
  return text.split('\n').flatMap((line) => {
    const match = LINE.exec(line);
    if (!match) return [];
    const [days, hours, minutes, seconds] = [4, 5, 6, 7].map((i) => Number(match[i] ?? 0));
    const time = ((days ?? 0) * 24 + (hours ?? 0)) * 3_600 + (minutes ?? 0) * 60 + (seconds ?? 0);
    return {
      pid: Number(match[1]),
      parentPid: Number(match[2]),
      bytes: Number(match[3]) * 1_024,
      cpuMs: Math.round(time * 1_000),
      name: match[8] ?? '',
      // The system gives a child whose parent ended to `launchd`, so its parent is always real.
      startedAt: null,
    };
  });
}

export function macosProbe(runner: ProbeRunner): ProcessProbe {
  return {
    open: () => Promise.resolve(),
    async tree(roots, signal) {
      const { exitCode, stdout } = await runner.run(
        PS,
        ['-A', '-o', 'pid=,ppid=,rss=,time=,ucomm='],
        TIMEOUT_MS,
        MAX_BYTES,
      );
      signal.throwIfAborted();
      const rows = exitCode === 0 ? parsePs(stdout) : [];
      if (rows.length === 0) throw new KodaError('core.internal', { detail: 'ps did not answer' });
      return selectTree(rows, roots);
    },
    close: () => undefined,
  };
}
