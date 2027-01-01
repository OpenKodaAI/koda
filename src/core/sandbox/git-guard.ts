import { watch, type FSWatcher } from 'node:fs';
import { join } from 'node:path';
import { isolateMetadata } from './git-reconcile';
import { GIT_REDIRECTS } from './profile';

/** Linux cannot bind an absent redirect without breaking Git. Quarantine it on appearance,
 * then reconcile the complete tree at exit even when an inotify event was lost. */
export function guardGitRedirects(dirs: readonly string[], existing: ReadonlySet<string>) {
  const watchers: FSWatcher[] = [];
  const pending = new Set<Promise<void>>();
  for (const dir of dirs) {
    try {
      const watcher = watch(dir, { persistent: false }, (_event, name) => {
        if (!name || !GIT_REDIRECTS.some((file) => file === name)) return;
        const path = join(dir, name);
        if (existing.has(path)) return;
        const task = isolateMetadata(path).catch(() => undefined);
        pending.add(task);
        void task.finally(() => pending.delete(task));
      });
      watcher.on('error', () => watcher.close());
      watchers.push(watcher);
    } catch {
      // The final reconciliation covers a missing watcher or exhausted inotify quota.
    }
  }
  return async () => {
    for (const watcher of watchers) watcher.close();
    await Promise.all(pending);
  };
}
