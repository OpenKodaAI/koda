import { TASK_LIMITS } from '@koda/contracts/entities/tasks';
import type { Db, WriteTx } from '../../db';
import { systemWriter } from '../board';
import type { DevelopmentDeps } from './ports';
import type { FoundIn } from './names';

/**
 * Branches and pull requests of tasks (L17 §5.5). One row each, in `task_link_suggestions`: a link
 * is an accepted suggestion, whoever accepted it.
 */

export interface Ref {
  repoId: string;
  kind: 'branch' | 'pull-request';
  /** The branch name, or the number of the pull request. */
  ref: string;
}

type Conn = Pick<Db | WriteTx, 'conn'>;

const taskIds = ({ conn }: Conn, { repoId, kind, ref }: Ref): string[] =>
  conn
    .prepare(
      `select task_id from task_link_suggestions
        where repo_id = ? and kind = ? and ref = ? and state = 'accepted' order by created_at, id`,
    )
    .pluck()
    .all(repoId, kind, ref) as string[];

export const tasksOf = (db: Conn, ref: Ref): string[] => taskIds(db, ref);
export const pullRef = (repoId: string, number: number): Ref => ({
  repoId,
  kind: 'pull-request',
  ref: number.toString(),
});
export const branchRef = (repoId: string, ref: string): Ref => ({ repoId, kind: 'branch', ref });

/** Everything linked to a task, the newest first. */
export const linksOf = ({ conn }: Conn, taskId: string): Ref[] =>
  conn
    .prepare(
      `select repo_id as repoId, kind, ref from task_link_suggestions
        where task_id = ? and state = 'accepted' order by created_at desc, id desc`,
    )
    .all(taskId) as Ref[];

const feed = (deps: DevelopmentDeps, tx: WriteTx, taskId: string) =>
  deps.feed.append(tx, [{ topic: 'tasks', entityId: taskId, op: 'upsert' }]);

/** Notes a new link in the history and gives a task without a project the one of the link. */
export function linked(deps: DevelopmentDeps, tx: WriteTx, taskId: string, link: Ref): void {
  const task = deps.board.reads.find(taskId);
  if (!task) return;
  const code = link.kind === 'branch' ? `::branch:${link.ref}` : `::pr:${link.ref}`;
  deps.board.writes.log(tx, taskId, { code }, systemWriter());
  if (task.repo_id === null)
    deps.board.writes.edit(tx, taskId, { repoId: link.repoId }, systemWriter());
}

/** Links a task. A link the user dismissed stays dismissed. */
export function addLink(
  deps: DevelopmentDeps,
  tx: WriteTx,
  taskId: string,
  link: Ref,
  foundIn: FoundIn,
): boolean {
  const { changes } = tx.conn
    .prepare(
      `insert into task_link_suggestions (id, task_id, repo_id, kind, ref, found_in, state, created_at)
       values (?, ?, ?, ?, ?, ?, 'accepted', ?)
       on conflict (task_id, repo_id, kind, ref) do update set state = 'accepted'
         where state = 'pending'`,
    )
    .run(deps.ids.ulid(), taskId, link.repoId, link.kind, link.ref, foundIn, deps.clock.now());
  if (changes === 0) return false;
  linked(deps, tx, taskId, link);
  return true;
}

/** Asks the user about a link. The oldest open question goes when there are too many. */
export function suggest(
  deps: DevelopmentDeps,
  tx: WriteTx,
  taskId: string,
  link: Ref,
  foundIn: FoundIn,
): void {
  const { changes } = tx.conn
    .prepare(
      `insert into task_link_suggestions (id, task_id, repo_id, kind, ref, found_in, state, created_at)
       values (?, ?, ?, ?, ?, ?, 'pending', ?)
       on conflict (task_id, repo_id, kind, ref) do nothing`,
    )
    .run(deps.ids.ulid(), taskId, link.repoId, link.kind, link.ref, foundIn, deps.clock.now());
  if (changes === 0) return;
  tx.conn
    .prepare(
      `delete from task_link_suggestions where task_id = ? and state = 'pending' and id not in (
         select id from task_link_suggestions where task_id = ? and state = 'pending'
          order by created_at desc, id desc limit ?)`,
    )
    .run(taskId, taskId, TASK_LIMITS.pendingSuggestions);
  feed(deps, tx, taskId);
}
