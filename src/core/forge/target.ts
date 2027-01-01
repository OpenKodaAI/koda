import type { Client } from './client';
import type { Db } from '../db';
import { attribution } from './cache';
import { fail } from './protocol';
function worktree(c: Client, n: number, tree: string | null, branch: string) {
  return c.d.db.conn
    .prepare(
      "select id from worktrees where repo_id=? and (origin_pull_number=? or (id=? and branch=?)) and state='ready' and archived_at is null order by updated_at desc,id desc limit 1",
    )
    .pluck()
    .get(c.t.repoId, n, tree, branch);
}
export function agent(c: Client, tree: string) {
  return c.d.activeAgent(tree);
}
export function eligibleAgent(db: Db, id: string | null | undefined) {
  if (id && db.conn.prepare("select 1 from agents where id=? and state='active'").get(id))
    return id;
  return undefined;
}

function roleOf(c: Client, review = false) {
  const value = c.d.db.conn
    .prepare('select ' + (review ? 'reviewer_agent_id' : 'ci_agent_id') + ' from repos where id=?')
    .pluck()
    .get(c.t.repoId);
  return typeof value === 'string' ? eligibleAgent(c.d.db, value) : undefined;
}
export function suggested(c: Client, n: number, branch: string, review = false, chosen?: string) {
  const a = attribution(c, n);
  const tree = worktree(c, n, a?.worktree_id ?? null, branch);
  const active = typeof tree === 'string' ? agent(c, tree) : undefined;
  const agentId = chosen ?? active ?? eligibleAgent(c.d.db, a?.agent_id) ?? roleOf(c, review);
  return {
    repoId: c.t.repoId,
    number: n,
    agentId,
    ...(typeof tree === 'string' ? { worktreeId: tree } : {}),
  };
}

export function role(c: Client) {
  return roleOf(c) ?? fail('code.no_agent');
}
export function target(c: Client, n: number, branch: string, review = false, chosen?: string) {
  const t = suggested(c, n, branch, review, chosen);
  return { ...t, agentId: t.agentId ?? fail(review ? 'code.no_session' : 'code.no_agent') };
}
