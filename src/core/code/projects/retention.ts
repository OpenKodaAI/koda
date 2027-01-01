import { hash } from './shared';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import type { Tree } from './catalog';
import type { ProjectsDeps } from './ports';

export const day = 86_400_000;
type Merge = { key: string; at: number; head: string | null };

export function setRetention(tx: WriteTx, tree: Tree, repoId: string, keep: boolean, now: number) {
  if (tree.repo_id !== repoId) throw new KodaError('code.worktree_not_found');
  if (tree.is_primary) throw new KodaError('worktree.primary');
  if (!!tree.keep_after_merge === keep) return;
  tx.conn
    .prepare(
      'update worktrees set keep_after_merge=?,cleanup_resumed_at=?,updated_at=? where id=? and repo_id=?',
    )
    .run(Number(keep), keep ? null : now, now, tree.id, repoId);
}

const warned = `select json_extract(payload,'$.worktreeId') from events where name='worktree.cleanup_scheduled'`;

function restart(tx: WriteTx, repoId: string, now: number) {
  tx.conn
    .prepare(
      `update worktrees set cleanup_resumed_at=? where repo_id=? and is_primary=0 and keep_after_merge=0 and id in (${warned})`,
    )
    .run(now, repoId);
}

export function watchForgeDefault(d: ProjectsDeps) {
  return d.domainBus.on('integration.default_changed', ({ accountId, integrationId }) => {
    const candidates = d.db.conn
      .prepare(
        `select distinct r.id from repos r join worktrees w on w.repo_id=r.id
       left join git_profiles p on p.id=r.git_profile_id or (r.git_profile_id is null and p.is_default=1)
       where r.forge=? and w.is_primary=0 and w.keep_after_merge=0
       and w.id in (${warned}) and p.integration_account_id is not ?`,
      )
      .pluck()
      .all(integrationId, accountId) as string[];
    const changed = candidates.filter((id) => d.forge.status(id).account?.id === accountId);
    if (changed.length)
      d.db.write((tx) => {
        for (const id of changed) restart(tx, id, d.clock.now());
      });
  });
}

// A selection can change twice between maintenance passes, without a second merged pull.
export function writeSelection<T>(d: ProjectsDeps, change: (tx: WriteTx) => T, repoId?: string) {
  return d.db.write((tx) => {
    const ids = tx.conn
      .prepare(
        `select distinct repo_id from worktrees where is_primary=0 and keep_after_merge=0
         and id in (${warned}) and (@id is null or repo_id=@id)`,
      )
      .pluck()
      .all({ id: repoId ?? null }) as string[];
    const scopes = ids.map((id) => [id, d.forge.cacheScope(id)] as const);
    const result = change(tx);
    for (const [id, before] of scopes) {
      if (before === d.forge.cacheScope(id)) continue;
      restart(tx, id, d.clock.now());
    }
    return result;
  });
}

export function merged(d: ProjectsDeps, t: Tree) {
  if (t.origin_pull_head === 'fork' || t.branch === 'HEAD') return;
  const scope = d.forge.cacheScope(t.repo_id);
  if (!scope) return;
  return d.db.conn
    .prepare(
      `select key,sort_at as at,json_extract(payload_json,'$.headSha') as head
       from forge_objects where kind='pull' and repo_id=? and state='merged' and instr(key,? || ':')=1
       and json_extract(payload_json,'$.sourceBranch')=? and sort_at>=?
       and json_extract(payload_json,'$.fork') is not 1
       order by sort_at desc,key desc limit 1`,
    )
    .get(t.repo_id, scope, t.branch, t.created_at) as Merge | undefined;
}

function latestNotice(d: ProjectsDeps, t: Tree, digest: string, since: number) {
  const { conn } = d.db;
  const latest = conn
    .prepare(
      `select at,json_extract(payload,'$.targetDigest') as digest from events
     where name='worktree.cleanup_scheduled' and json_extract(payload,'$.worktreeId')=?
     and json_extract(payload,'$.repoId')=? order by seq desc limit 1`,
    )
    .get(t.id, t.repo_id) as { at: number; digest: string | null } | undefined;
  if (!latest || latest.digest !== digest || latest.at < since) return null;
  return latest.at;
}

export function eligible(d: ProjectsDeps, t: Tree) {
  const value = d.settings.get('git.autoCleanupWorktrees');
  if (t.keep_after_merge || (value !== '1d' && value !== '7d' && value !== '30d')) return;
  const last = merged(d, t);
  const now = d.clock.now();
  if (!last?.head || last.at > now - Number.parseInt(value, 10) * day) return;
  // A keep decision and its cancellation can share a millisecond with an earlier notice.
  const since = Math.max(last.at, (t.cleanup_resumed_at ?? -1) + 1);
  if (now < since) return;
  const targetDigest = hash([last.key, last.head, last.at]);
  const notice = latestNotice(d, t, targetDigest, since);
  return { head: last.head, targetDigest, notice, due: notice !== null && notice <= now - day };
}
