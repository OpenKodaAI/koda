import * as z from 'zod';
import type { WorktreeView } from '@koda/contracts/entities/code';
import type { Tree } from './catalog';
import type { ProjectsDeps } from './ports';

const cachedPull = z.object({
  number: z.int().positive(),
  checks: z.array(z.object({ status: z.string() })),
});
export function activity(
  d: ProjectsDeps,
  t: Tree,
  scope: string | null,
): Pick<WorktreeView, 'status' | 'sessionIds' | 'checks' | 'pullRequestNumber'> {
  const { conn } = d.db;
  const sessionIds = conn
    .prepare(
      'select sessions.id from sessions join conversations c on sessions.conversation_id=c.id where c.worktree_id=? and c.deleted_at is null order by sessions.created_at desc,sessions.id desc limit 10000',
    )
    .pluck()
    .all(t.id) as WorktreeView['sessionIds'];
  const run = conn
    .prepare(
      `select runs.status,runs.ended_at from runs join conversations c on runs.conversation_id=c.id where c.worktree_id=? and c.deleted_at is null order by case when runs.status in ('waiting_input','waiting_approval') then 0 when runs.status in ('running','queued') then 1 else 2 end, runs.updated_at desc,runs.id desc limit 1`,
    )
    .get(t.id) as { status: string; ended_at: number | null } | undefined;
  let status: WorktreeView['status'] = 'idle';
  if (run) {
    if (run.status.startsWith('waiting_')) status = 'needs-you';
    else if (['running', 'queued'].includes(run.status)) status = 'working';
    else if (run.status === 'failed') status = 'failed';
    else if (run.status === 'completed' && run.ended_at && run.ended_at > d.clock.now() - 86400000)
      status = 'done';
  }
  const pull = activePull(d, t, scope);
  return { sessionIds, status, pullRequestNumber: pull?.number, checks: checks(pull?.checks) };
}

function activePull(d: ProjectsDeps, t: Tree, scope: string | null) {
  if (!scope) return;
  const origin = t.origin_pull_number ? scope + ':' + t.origin_pull_number : null;
  const json = d.db.conn
    .prepare(
      `select payload_json from forge_objects
       where kind='pull' and repo_id=@repo and state in ('open','draft')
       and instr(key,@scope || ':')=1
       and (key=@origin or (@origin is null and json_extract(payload_json,'$.sourceBranch')=@branch
         and json_extract(payload_json,'$.fork') is not 1))
       order by sort_at desc,key desc limit 1`,
    )
    .pluck()
    .get({ repo: t.repo_id, scope, branch: t.branch, origin });
  return cachedPull.safeParse(typeof json === 'string' ? JSON.parse(json) : null).data;
}

function checks(items: { status: string }[] | undefined): WorktreeView['checks'] {
  if (!items?.length) return;
  if (items.some(({ status }) => status === 'failure' || status === 'cancelled')) return 'failing';
  if (items.some(({ status }) => status === 'running' || status === 'queued')) return 'pending';
  return 'passing';
}
