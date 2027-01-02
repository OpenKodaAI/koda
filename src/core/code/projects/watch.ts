import { statSync } from 'node:fs';
import { publishEvent } from '../../db';
import type { WatchHandle } from '../../workspace';
import type { WorkingCopy } from '../ports';
import type { ProjectsDeps } from './ports';
import type { Catalog } from './catalog';
import { status } from './status';
import { exclusive } from './shared';
import { gitDir } from './membership';
const POLL_MS = 5000;
const SKIPPED = ['node_modules', 'dist', 'build', 'target', '.venv', 'venv'];
/** What Git writes in the directory of a worktree when its head moves. */
const HEAD_FILES = /^(HEAD|ORIG_HEAD|COMMIT_EDITMSG|index)$/;
function modifiedAt(directory: string) {
  try {
    return statSync(directory, { bigint: true }).mtimeNs;
  } catch {
    return null;
  }
}
type Watch = {
  handle?: WatchHandle;
  /** The Git directory of this worktree. Outside it when linked. */
  git?: WatchHandle;
  cancel?: () => void;
  idle?: () => void;
  polling: boolean;
  /** Between two looks when nothing tells of a change. */
  every: number;
  head: string;
  dirty: boolean;
  refreshing?: boolean;
  trailing?: boolean;
};
export function monitor(
  d: ProjectsDeps,
  c: Catalog,
  stop: AbortSignal,
  /** Who hears of a new head. One set for all computers. */
  listeners = new Set<() => void>(),
  /** Whether the folder still is what it was (ADR 0212). */
  look: (repoId: string) => Promise<unknown> = async () => undefined,
) {
  const watches = new Map<string, Watch>();
  const lock = exclusive();
  const running = new Set<Promise<unknown>>();
  /** Windows that show the head of a worktree. Its watch stays as long as they do. */
  const held = new Map<string, number>();
  function forget(id: string) {
    const watch = watches.get(id);
    watch?.cancel?.();
    watch?.idle?.();
    watch?.handle?.[Symbol.dispose]();
    watch?.git?.[Symbol.dispose]();
    watches.delete(id);
  }
  function schedule(id: string, watch: Watch) {
    if (stop.aborted || watches.get(id) !== watch) return;
    if (watch.refreshing) {
      watch.trailing = true;
      return;
    }
    watch.refreshing = true;
    const task = refresh(id, stop, true)
      .catch(() => undefined)
      .finally(() => {
        running.delete(task);
        watch.refreshing = false;
        if (watch.polling) poll(id, watch);
        else if (watch.trailing) {
          watch.trailing = false;
          schedule(id, watch);
        }
      });
    running.add(task);
  }
  function poll(id: string, watch: Watch) {
    if (stop.aborted || watches.get(id) !== watch) return;
    watch.cancel?.();
    watch.trailing = false;
    watch.cancel = d.clock.setTimer(watch.polling ? watch.every : 300, () => schedule(id, watch));
  }
  function attach(w: WorkingCopy, ignored: string[], head: string, git: string | null) {
    const id = w.worktreeId;
    forget(id);
    const watch: Watch = { head, polling: false, every: POLL_MS, dirty: false };
    watches.set(id, watch);
    const ignore = SKIPPED.map((dir) => '**/' + dir + '/**');
    for (const entry of ignored) ignore.push(entry.endsWith('/') ? entry + '**' : entry);
    try {
      watch.handle = d.workspace.watch(w.root, { recursive: true, ignore }, (e) => {
        const path = e.path?.replaceAll('\\', '/');
        if (path?.startsWith('.git/') && !/^\.git\/(HEAD|index|refs\/)/.test(path)) return;
        if (path?.endsWith('.gitignore')) watch.dirty = true;
        poll(id, watch);
      });
      // On Linux a recursive watch loses a file that Git replaced once. The one of its directory
      // does not (R4429).
      if (git)
        watch.git = d.workspace.watch(git, { recursive: false, ignore: [] }, (e) => {
          if (e.path === null || HEAD_FILES.test(e.path)) poll(id, watch);
        });
      watch.polling = [watch.handle, watch.git].some((handle) => handle?.mode === 'polling');
      if (watch.polling) {
        watch.every = Math.max(POLL_MS, watch.handle.pollIntervalMs ?? 0);
        watch.handle[Symbol.dispose]();
        watch.git?.[Symbol.dispose]();
      }
    } catch {
      watch.polling = true;
    }
    if (watch.polling) poll(id, watch);
    return watch;
  }
  function renew(id: string, watch: Watch) {
    watch.idle?.();
    watch.idle = d.clock.setTimer(60000, () => {
      if (c.busy(id) || held.has(id)) renew(id, watch);
      else forget(id);
    });
  }
  function refresh(id: string, signal = stop, notify = false) {
    return lock.run(id, async () => {
      // On a host the folder is asked by who opens the project and by each run.
      if (d.hostId === undefined) await look(c.tree(id).repo_id);
      const w = c.checkout(id);
      const existing = watches.get(id);
      const replace =
        !existing || existing.dirty || (!existing.polling && existing.handle?.mode === 'polling');
      const local = d.hostId === undefined;
      const git = local
        ? gitDir(w.mainRoot, w.root)
        : ((await d.gitDirOf?.(w.mainRoot, w.root)) ?? null);
      const before = local && git && modifiedAt(git);
      const { state, head, ignored, added, removed } = await status(d, c, w, signal, replace);
      stop.throwIfAborted();
      signal.throwIfAborted();
      const t = c.tree(id);
      const watched = replace ? attach(w, ignored, head, git) : existing;
      // The head can move after Git read it and before anybody watched.
      if (replace && local && git && modifiedAt(git) !== before) poll(id, watched);
      if (!notify || replace) renew(id, watched);
      state.polling = watched.polling;
      const changed = t.branch !== state.branch || t.added !== added || t.removed !== removed;
      const seen = existing?.head;
      const headChanged = seen !== undefined && head !== seen && !!head;
      // Before the write, so that who hears of it reads the new head.
      watched.head = head;
      if (changed || notify || headChanged)
        d.db.write((tx) => {
          if (changed)
            tx.conn
              .prepare('update worktrees set added=?,removed=?,branch=?,updated_at=? where id=?')
              .run(added, removed, state.branch, d.clock.now(), id);
          if (headChanged)
            publishEvent(d, tx, 'worktree.head_changed', 'system', { worktreeId: t.id, head });
          c.feed(tx, t.repo_id, id);
        });
      if (head !== seen) for (const listener of listeners) listener();
      return { value: state, changeSeq: d.feed.head() };
    });
  }
  function begin(id: string) {
    const task = refresh(id)
      // A worktree that is gone, or not trusted yet, has no head to follow.
      .catch(() => undefined)
      .finally(() => running.delete(task));
    running.add(task);
  }
  /** Keeps the head current while a window shows it. Returns the way to stop. */
  function hold(id: string) {
    held.set(id, (held.get(id) ?? 0) + 1);
    begin(id);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (held.get(id) ?? 1) - 1;
      if (left > 0) held.set(id, left);
      else held.delete(id);
    };
  }
  return {
    refresh,
    forget,
    hold,
    /** The folder got a repository, or lost it. */
    renewed(id: string) {
      forget(id);
      for (const listener of listeners) listener();
      if (held.has(id) && !stop.aborted) begin(id);
    },
    /** The commit that the last look found. Undefined: nobody looks at this worktree. */
    head: (id: string) => watches.get(id)?.head,
    onHeadChanged(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async close() {
      for (const id of watches.keys()) forget(id);
      await Promise.allSettled(running);
    },
  };
}
export type Monitor = ReturnType<typeof monitor>;
