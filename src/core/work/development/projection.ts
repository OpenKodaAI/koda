import type { PullStage, TaskDevelopment } from '@koda/contracts/entities/tasks';
import type { WriteTx } from '../../db';
import type { TriggerLinks } from '../board';
import type { DevelopmentDeps, PullFacts } from './ports';
import { branchRef, linksOf, pullRef, tasksOf } from './store';

/** `task_development`: the one branch and pull request a task shows (L17 §2.3, §5.5). */

const isOpen = (pull: PullFacts) => pull.state === 'open' || pull.state === 'draft';

function stageOf(pull: PullFacts): PullStage {
  if (pull.state !== 'open') return pull.state;
  if (pull.reviewDecision !== 'review-required') return pull.reviewDecision;
  return pull.reviewers.some((reviewer) => reviewer.state === 'pending')
    ? 'review-requested'
    : 'open';
}

function checksOf({ checks }: PullFacts): 'passing' | 'failing' | 'running' | 'none' {
  if (checks.some((check) => check.status === 'failure')) return 'failing';
  if (checks.some((check) => check.status === 'running' || check.status === 'queued'))
    return 'running';
  return checks.some((check) => check.status === 'success') ? 'passing' : 'none';
}

/** The newest open pull request, else the one that ended last. */
function shown(pulls: readonly PullFacts[]): PullFacts | undefined {
  const newest = (key: 'createdAt' | 'updatedAt', from: readonly PullFacts[]) =>
    [...from].sort((a, b) => Date.parse(b[key]) - Date.parse(a[key]) || b.number - a.number)[0];
  return newest('createdAt', pulls.filter(isOpen)) ?? newest('updatedAt', pulls);
}

const COLUMNS = [
  'repo_id',
  'branch_name',
  'worktree_id',
  'branch_commits',
  'pr_number',
  'pr_title',
  'pr_href',
  'pr_stage',
  'pr_checks',
  'pr_head_sha',
  'pr_additions',
  'pr_deletions',
] as const;
type Values = Record<(typeof COLUMNS)[number], string | number | null>;

function valuesOf(deps: DevelopmentDeps, tx: WriteTx, taskId: string): Values | undefined {
  const links = linksOf(tx, taskId);
  const pulls = links.flatMap((link) => {
    const pull =
      link.kind === 'pull-request' ? deps.forge.pull(link.repoId, Number(link.ref)) : undefined;
    return pull ? [pull] : [];
  });
  const pull = shown(pulls);
  // The branch of another repository is no branch of this project.
  const branch =
    pull && !pull.fork
      ? branchRef(pull.repoId, pull.sourceBranch)
      : links.find((link) => link.kind === 'branch');
  if (!pull && !branch) return undefined;
  const tree = deps.projects
    .taskTrees()
    .find((row) => row.taskId === taskId && row.branch === branch?.ref);
  return {
    repo_id: pull?.repoId ?? branch?.repoId ?? null,
    branch_name: branch?.ref ?? null,
    worktree_id: tree?.id ?? null,
    branch_commits: pull && !pull.fork ? pull.commits : null,
    pr_number: pull?.number ?? null,
    pr_title: pull?.title ?? null,
    pr_href: pull ? `/code/${pull.repoId}/pulls/${pull.number.toString()}` : null,
    pr_stage: pull ? stageOf(pull) : null,
    pr_checks: pull ? checksOf(pull) : null,
    pr_head_sha: pull?.headSha ?? null,
    pr_additions: pull?.added ?? null,
    pr_deletions: pull?.removed ?? null,
  };
}

/** Writes what a task shows from its links and the forge cache; nothing when it is the same. */
export function refresh(deps: DevelopmentDeps, tx: WriteTx, taskId: string): void {
  const values = valuesOf(deps, tx, taskId);
  const row = tx.conn
    .prepare(`select ${COLUMNS.join(', ')} from task_development where task_id = ?`)
    .get(taskId) as Values | undefined;
  if (!values) {
    if (!row) return;
    tx.conn.prepare('delete from task_development where task_id = ?').run(taskId);
  } else {
    if (row && COLUMNS.every((name) => row[name] === values[name])) return;
    tx.conn
      .prepare(
        `insert into task_development (task_id, ${COLUMNS.join(', ')}, updated_at)
         values (?, ${COLUMNS.map(() => '?').join(', ')}, ?)
         on conflict (task_id) do update set updated_at = excluded.updated_at,
           ${COLUMNS.map((name) => `${name} = excluded.${name}`).join(', ')}`,
      )
      .run(taskId, ...COLUMNS.map((name) => values[name]), deps.clock.now());
  }
  deps.feed.append(tx, [{ topic: 'tasks', entityId: taskId, op: 'upsert' }]);
}

/** Which tasks an event moves (L17 §4.1). A suggestion is no link, so it fires nothing. */
export function triggerLinks(deps: DevelopmentDeps): Omit<TriggerLinks, 'ofRun'> {
  return {
    ofBranch: (repoId, branch) => tasksOf(deps.db, branchRef(repoId, branch)),
    ofPull: (repoId, { number, headSha }) =>
      (number === undefined ? deps.forge.pullsAt(repoId, headSha) : [number]).flatMap((n) =>
        tasksOf(deps.db, pullRef(repoId, n)).map((taskId) => ({ taskId, number: n })),
      ),
    otherPullOpen: (taskId, repoId, number) =>
      linksOf(deps.db, taskId).some((link) => {
        if (link.kind !== 'pull-request') return false;
        if (link.repoId === repoId && link.ref === number.toString()) return false;
        const pull = deps.forge.pull(link.repoId, Number(link.ref));
        return pull !== undefined && isOpen(pull);
      }),
  };
}

type Row = Values & { task_id: string };
type Code = Pick<TaskDevelopment, 'branch' | 'pull'>;

export function codeFacets(
  deps: DevelopmentDeps,
  taskIds: readonly string[],
): ReadonlyMap<string, Code> {
  const rows = deps.db.conn
    .prepare(
      `select task_id, ${COLUMNS.join(', ')} from task_development
        where task_id in (select value from json_each(?))`,
    )
    .all(JSON.stringify(taskIds)) as Row[];
  return new Map(
    rows.flatMap((row): [string, Code][] => {
      const repo = deps.projects.get(String(row.repo_id))?.name;
      return repo === undefined ? [] : [[row.task_id, toCode(row, repo)]];
    }),
  );
}

function toCode(row: Row, repo: string): Code {
  const pull = row.pr_number !== null && row.pr_stage !== null && row.pr_href !== null;
  return {
    ...(row.branch_name === null
      ? {}
      : {
          branch: {
            repo,
            name: String(row.branch_name),
            commits: row.branch_commits as number | null,
          },
        }),
    ...(pull
      ? {
          pull: {
            repo,
            number: Number(row.pr_number),
            title: String(row.pr_title ?? ''),
            stage: row.pr_stage as PullStage,
            checks: (row.pr_checks ?? 'none') as 'none',
            additions: row.pr_additions as number | null,
            deletions: row.pr_deletions as number | null,
            href: String(row.pr_href),
          },
        }
      : {}),
  };
}
