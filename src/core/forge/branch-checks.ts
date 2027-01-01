import * as z from 'zod';
import type { Db } from '../db';
import { json } from './protocol';
import type { Pool } from './quota';

/** What the forge said about the head of a worktree, from what L20 stored (L22 §5.1). */

export type BranchChecks = 'passing' | 'failing' | 'pending' | 'unknown';

const PipelineSchema = z.object({ name: z.string() });
const PullSchema = z.object({
  headSha: z.string(),
  checks: z.array(z.object({ status: z.string() })),
});

function rollup(states: readonly string[]): BranchChecks | undefined {
  if (states.length === 0) return undefined;
  const some = (...names: string[]) => states.some((state) => names.includes(state));
  if (some('failure', 'cancelled')) return 'failing';
  return some('running', 'queued') ? 'pending' : 'passing';
}

/** The open pull of a worktree, as the sidebar finds it: the one it came from, else its branch. */
export function openPull(db: Db) {
  const row = db.conn
    .prepare(
      `select f.key from forge_objects f join worktrees w on w.repo_id = f.repo_id
        where w.id = @id and f.kind = 'pull' and f.state in ('open', 'draft')
          and instr(f.key, @scope || ':') = 1
          and case when w.origin_pull_number is null
            then json_extract(f.payload_json, '$.sourceBranch') = w.branch
              and json_extract(f.payload_json, '$.fork') is not 1
            else f.key = @scope || ':' || w.origin_pull_number end
        order by f.sort_at desc, f.key desc limit 1`,
    )
    .pluck();
  return (worktreeId: string, scope: string): number | undefined => {
    const key = z.string().safeParse(row.get({ id: worktreeId, scope })).data;
    return key === undefined ? undefined : Number(key.slice(key.lastIndexOf(':') + 1));
  };
}

export function branchChecks(pool: Pool) {
  const { conn } = pool.deps.db;
  const pullOf = openPull(pool.deps.db);
  const payload = conn
    .prepare(
      "select payload_json from forge_objects where repo_id = ? and kind = 'pull' and key = ?",
    )
    .pluck();
  const pipelines = conn.prepare<[string, string, string], { state: string; payload_json: string }>(
    `select state, payload_json from forge_objects
      where repo_id = ? and kind = 'pipeline' and head_sha = ? and instr(key, ? || ':') = 1
      order by sort_at desc, key desc`,
  );

  /** Undefined: the commit has no checks. */
  return (repoId: string, worktreeId: string, sha: string): BranchChecks | undefined => {
    const scope = pool.cacheScope(repoId);
    if (scope === undefined || pool.status(repoId).state === 'offline') return 'unknown';
    // The pull knows every check, those of other services included.
    const number = pullOf(worktreeId, scope);
    if (number !== undefined) {
      const stored = payload.get(repoId, `${scope}:${String(number)}`);
      const pull = PullSchema.safeParse(json(z.string().parse(stored))).data;
      if (pull?.headSha === sha && pull.checks.length > 0)
        return rollup(pull.checks.map(({ status }) => status));
    }
    // A workflow that ran twice for one commit counts with its last run.
    const last = new Map<string, string>();
    for (const row of pipelines.all(repoId, sha, scope)) {
      const name = PipelineSchema.safeParse(json(row.payload_json)).data?.name;
      if (name !== undefined && !last.has(name)) last.set(name, row.state);
    }
    return rollup([...last.values()]);
  };
}
