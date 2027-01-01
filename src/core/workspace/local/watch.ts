import { statSync, watch as fsWatch, type FSWatcher } from 'node:fs';
import { matchesGlob } from 'node:path';
import type { Clock } from '../../kernel';
import type { WatchEvent, WatchHandle } from '../ports';
import { walk } from './list';
import { NO_IGNORE } from './gitignore';
import { errno } from './verified';

/**
 * `watch` (L08 §5.7): `fs.watch` where it works; when the OS refuses a native watcher (`ENOSPC`,
 * `EMFILE`) the handle falls back to polling on the kernel clock and says so in `mode`.
 */

export const LOCAL_POLL_MS = 2_000;
export const WATCH_STARTUP_MS = 250;

type OpenWatch = (
  path: string,
  options: { recursive: boolean },
  listener: (kind: string, file: string | null) => void,
) => FSWatcher;

function rootStamp(path: string): bigint | null {
  try {
    return statSync(path, { bigint: true }).mtimeNs;
  } catch {
    return null;
  }
}

function ignored(path: string | null, ignore: readonly string[]): boolean {
  return path !== null && ignore.some((g) => matchesGlob(path, g));
}

function poller(
  clock: Clock,
  root: string,
  recursive: boolean,
  emit: (e: WatchEvent) => void,
): () => void {
  let previous = new Map<string, number>();
  let stopped = false;
  let cancel: () => void = () => undefined;
  const scan = async () => {
    const { entries } = await walk(root, {
      depth: recursive ? 32 : 1,
      hidden: true,
      ignore: NO_IGNORE,
      cap: 50_000,
    });
    const next = new Map(entries.map((e) => [e.name, e.mtimeMs] as const));
    for (const [path, mtime] of next) {
      const before = previous.get(path);
      if (before === undefined) emit({ kind: 'rename', path });
      else if (before !== mtime) emit({ kind: 'change', path });
    }
    for (const path of previous.keys()) if (!next.has(path)) emit({ kind: 'rename', path });
    previous = next;
  };
  const tick = () => {
    if (stopped) return;
    void scan().finally(() => {
      if (!stopped) cancel = clock.setTimer(LOCAL_POLL_MS, tick);
    });
  };
  void walk(root, { depth: recursive ? 32 : 1, hidden: true, ignore: NO_IGNORE, cap: 50_000 }).then(
    ({ entries }) => {
      previous = new Map(entries.map((e) => [e.name, e.mtimeMs] as const));
      if (!stopped) cancel = clock.setTimer(LOCAL_POLL_MS, tick);
    },
  );
  return () => {
    stopped = true;
    cancel();
  };
}

export function watchLocal(
  clock: Clock,
  path: string,
  opts: { recursive: boolean; ignore: readonly string[]; forcePolling?: boolean },
  onEvent: (event: WatchEvent) => void,
  open: OpenWatch = fsWatch,
): WatchHandle {
  let closed = false;
  let seen = false;
  const initial = rootStamp(path);
  const emit = (e: WatchEvent) => {
    seen = true;
    if (!closed && !ignored(e.path, opts.ignore)) onEvent(e);
  };
  const refresh = () => emit({ kind: 'change', path: null });
  let watcher: FSWatcher | null = null;
  let stopPolling: (() => void) | undefined;
  function startPolling() {
    if (closed || stopPolling) return;
    watcher?.close();
    watcher = null;
    stopPolling = poller(clock, path, opts.recursive, emit);
  }
  if (!opts.forcePolling) {
    try {
      watcher = open(path, { recursive: opts.recursive }, (kind, file) =>
        emit({ kind: kind === 'change' ? 'change' : 'rename', path: file ? String(file) : null }),
      );
      watcher.once('error', () => {
        startPolling();
        refresh();
      });
    } catch (error) {
      const code = errno(error);
      if (code !== 'ENOSPC' && code !== 'EMFILE') throw error;
    }
  }
  if (!watcher) startPolling();
  // FSEvents may subscribe after the first write. A directory stamp is bounded even on a large tree.
  const cancel = clock.setTimer(WATCH_STARTUP_MS, () => {
    if (!seen && !closed && initial !== rootStamp(path)) refresh();
  });
  return {
    get mode() {
      return watcher ? ('native' as const) : ('polling' as const);
    },
    get pollIntervalMs() {
      return watcher ? null : LOCAL_POLL_MS;
    },
    [Symbol.dispose]() {
      if (closed) return;
      closed = true;
      cancel();
      watcher?.close();
      stopPolling?.();
    },
  };
}
