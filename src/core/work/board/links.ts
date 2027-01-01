import type { Db } from '../../db';
import type { LinkedPull, TriggerLinks } from './ports';

const OPEN_STAGES = "('draft', 'open', 'review-requested', 'changes-requested', 'approved')";

/** The links as the tables hold them; finding new ones is the development module's part (§5.5). */
export function storedLinks({ conn }: Db): TriggerLinks {
  const byRun = conn.prepare('select task_id from task_runs where run_id = ?').pluck();
  const byBranch = conn
    .prepare('select task_id from task_development where repo_id = ? and branch_name = ?')
    .pluck();
  const byPull = conn.prepare(
    `select task_id as taskId, pr_number as number from task_development
      where repo_id = ? and pr_number is not null and (pr_number = ? or (? is null and pr_head_sha = ?))`,
  );
  const otherOpen = conn.prepare(
    `select 1 from task_development where task_id = ? and pr_stage in ${OPEN_STAGES}
        and (repo_id <> ? or pr_number <> ?)`,
  );
  return {
    ofRun: (runId) => byRun.all(runId) as string[],
    ofBranch: (repoId, branch) => byBranch.all(repoId, branch) as string[],
    ofPull: (repoId, { number = null, headSha }: { number?: number | null; headSha: string }) =>
      byPull.all(repoId, number, number, headSha) as LinkedPull[],
    otherPullOpen: (taskId, repoId, number) => otherOpen.get(taskId, repoId, number) !== undefined,
  };
}
