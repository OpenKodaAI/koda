import { publishEvent } from '../../db';
import type { ProjectsDeps } from './ports';
import type { Catalog, Tree } from './catalog';
import type { ProjectService } from '../ports';
import { prune } from './checkpoints';
import { eligible, day } from './retention';
import { listed } from './discovery';
import { commands } from './shared';
import { transition } from './scripts';
const minute = 60000;

export function recover(d: ProjectsDeps, c: Catalog) {
  const torn = d.db.conn
    .prepare(
      "select * from worktrees where state in ('creating','copying','setup','archiving','removing')",
    )
    .all() as Tree[];
  for (const t of torn) {
    if (t.state === 'setup') transition(d, c, t.id, 'ready', 'failed');
    else if (t.state === 'creating') transition(d, c, t.id, 'failed');
    else transition(d, c, t.id, 'ready');
  }
}
async function clean(
  d: ProjectsDeps,
  c: Catalog,
  api: ProjectService,
  t: Tree,
  signal: AbortSignal,
) {
  if (t.is_primary || c.busy(t.id)) return;
  const worktreeId = t.id,
    repoId = t.repo_id;
  if (t.state === 'failed' && t.updated_at < d.clock.now() - day) {
    if (!(await d.workspace.lstat(t.path)))
      await api.removeWorktree(
        { worktreeId },
        { principal: 'system', clientId: 'cleanup', signal },
      );
    return;
  }
  if (t.state !== 'ready') return;
  if (!eligible(d, t)) return;
  const w = c.resolve(t.id);
  const checked = await commands(
    d,
    w.root,
    signal,
  )(['status', '--porcelain=v2', '-z', '--untracked-files=all']);
  if (checked.data || c.busy(t.id)) return;
  const actual = (await listed(d, w.mainRoot, signal)).find((a) => a.path === w.root);
  const target = eligible(d, c.tree(t.id));
  if (!target || actual?.branch !== t.branch || actual.head !== target.head || c.busy(t.id)) return;
  if (target.notice === null)
    d.db.write((tx) => {
      publishEvent(d, tx, 'worktree.cleanup_scheduled', 'system', {
        repoId,
        worktreeId,
        targetDigest: target.targetDigest,
      });
      c.feed(tx, repoId, worktreeId);
    });
  else if (target.due)
    await api.removeWorktree({ worktreeId }, { principal: 'system', clientId: 'cleanup', signal });
}
export async function maintenance(
  d: ProjectsDeps,
  c: Catalog,
  api: ProjectService,
  signal: AbortSignal,
  pruning = true,
) {
  const interval = Number.parseInt(String(d.settings.get('git.autoFetch') ?? '15m'), 10);
  const ids = d.db.conn
    .prepare("select id,last_fetch_at from repos where host_id is ? and trust='trusted' and git=1")
    .all(d.hostId ?? null) as { id: string; last_fetch_at: number | null }[];
  for (const { id, last_fetch_at } of ids) {
    if (signal.aborted) return;
    try {
      if (c.projects.busy(id) || !c.trusted(c.row(id))) continue;
      const primary = c.primary(id);
      if (
        [5, 15, 60].includes(interval) &&
        (!last_fetch_at || last_fetch_at <= d.clock.now() - interval * minute)
      ) {
        await Promise.resolve(
          api.fetch({ repoId: id }, { principal: 'system', clientId: 'background', signal }),
        ).catch(() => undefined);
      }
      if (pruning) {
        await c.authority(primary, signal);
        await prune(d, primary, signal);
        await commands(d, primary.root, signal)(['worktree', 'prune']);
      }
      for (const tree of c.trees(id)) await clean(d, c, api, tree, signal);
    } catch {
      continue;
    }
  }
}
export function schedule(
  d: ProjectsDeps,
  c: Catalog,
  api: ProjectService,
  signal: AbortSignal,
  /** The hosts that are connected now, each with what works there. */
  others: () => readonly { d: ProjectsDeps; c: Catalog }[] = () => [],
) {
  recover(d, c);
  let lastPrune: number | undefined;
  let pending: Promise<void> | undefined;
  let cancel = () => {};
  function start() {
    if (signal.aborted) return;
    const due = lastPrune === undefined || d.clock.now() - lastPrune >= day;
    if (due) lastPrune = d.clock.now();
    const all = async () => {
      await maintenance(d, c, api, signal, due);
      for (const at of others()) await maintenance(at.d, at.c, api, signal, due);
    };
    pending = all()
      .catch(() => undefined)
      .finally(() => {
        if (!signal.aborted) cancel = d.clock.setTimer(minute, start);
      });
  }
  cancel = d.clock.setTimer(minute, start);
  return async () => {
    cancel();
    await pending;
  };
}
