import * as z from 'zod';
import type { ForgeDeps } from './ports';
import { openPull } from './branch-checks';
import { parse, scope } from './protocol';
import { LONGEST_LIMIT_MS } from './quota';
interface Subject {
  number?: number;
  pipelineId?: string;
  /** Only the checks of this worktree are on screen (L22 §5.2), not the lists of the project. */
  checksOf?: string;
}
export function visibility(d: ForgeDeps) {
  const watchers = new Map<string, Map<string, Subject>>();
  const pullOf = openPull(d.db);
  function visible(repoId: string, subject: Subject = {}) {
    const key = d.ids.ulid();
    const set = watchers.get(repoId) ?? new Map<string, Subject>();
    set.set(key, subject);
    watchers.set(repoId, set);
    return () => {
      set.delete(key);
      if (!set.size && watchers.get(repoId) === set) watchers.delete(repoId);
    };
  }
  /** A list is current only while its own page is on screen. */
  function listed(repoId: string) {
    return [...(watchers.get(repoId)?.values() ?? [])].some(
      (subject) => subject.checksOf === undefined,
    );
  }
  function due() {
    const current = new Map<string, { repo: string; resource: string; interval: number }>();
    function watch(repo: string, resource: string, interval: number) {
      const key = repo + ':' + resource;
      if ((current.get(key)?.interval ?? Infinity) > interval)
        current.set(key, { repo, resource, interval });
    }
    function lists(repo: string, interval: number) {
      for (const kind of ['pulls', 'issues', 'pipelines']) watch(repo, kind, interval);
    }
    const open = d.db.conn
      .prepare(
        `select distinct p.repo_id from koda_pulls p join forge_objects f on p.repo_id=f.repo_id and f.kind='pull' and f.state in ('open','draft') and f.key like '%:'||p.number`,
      )
      .pluck()
      .all();
    for (const repo of open) if (typeof repo === 'string') lists(repo, 300000);
    const running = d.db.conn
      .prepare(
        `select f.repo_id,f.key from forge_objects f where kind='pipeline' and state='running' and exists(select 1 from worktrees w join conversations c on w.id=c.worktree_id where c.active_session_id is not null and w.repo_id=f.repo_id and w.branch=json_extract(f.payload_json,'$.branch'))`,
      )
      .all();
    for (const item of running) {
      const { repo_id, key } = parse(z.object({ repo_id: z.string(), key: z.string() }), item);
      const t = d.resolve(repo_id);
      if (t && key.startsWith(scope(t) + ':')) watch(repo_id, 'pipeline:' + key.slice(65), 60000);
    }
    for (const [repo, set] of watchers) {
      if (listed(repo)) lists(repo, 60000);
      for (const s of set.values()) {
        if (s.checksOf !== undefined) {
          watch(repo, 'pipelines', 60000);
          // How a pull that somebody opened outside Koda becomes known.
          watch(repo, 'pulls', 300000);
          const t = d.resolve(repo);
          const number = t && pullOf(s.checksOf, scope(t));
          if (number) watch(repo, 'pull:' + number, 60000);
        }
        if (s.number) watch(repo, 'pull:' + s.number, 30000);
        if (s.pipelineId) watch(repo, 'pipeline:' + s.pipelineId, 10000);
      }
    }
    const schedule = d.db.conn.prepare(
      'select next_poll_at-interval_ms+max(?,case when interval_ms=300000 then 300000 else 0 end) from forge_sync where repo_id=? and resource=? and backoff_ms=0 and rate_reset_at is null union all select next_poll_at from forge_sync where repo_id=? and resource=? and (backoff_ms>0 or rate_reset_at is not null)',
    );
    return [...current.values()].filter(({ repo, resource, interval }) => {
      const next = schedule.pluck().get(interval, repo, resource, repo, resource);
      const now = d.clock.now();
      // Nothing waits longer than a limit can. A later moment is of a header before R5756.
      return typeof next !== 'number' || next <= now || next > now + 2 * LONGEST_LIMIT_MS;
    });
  }
  return { due, visible, watching: listed };
}
