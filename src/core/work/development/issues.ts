import type { IssueView } from '@koda/contracts/entities/forge';
import { TASK_LIMITS } from '@koda/contracts/entities/tasks';
import type { WorkEvents, WriteTx } from '../../db';
import { isKodaError, KodaError } from '../../kernel';
import { firstOf, isClosed, systemWriter, type TaskRow } from '../board';
import type { DevelopmentDeps, IssueFacts } from './ports';

/**
 * Forge issues as tasks (L17 §5.10.2, §5.10.3): one import, then one way. Every word of an issue is
 * a third party's: it changes the task and starts nothing.
 */

const COMMENTS = 20;
const CLOSED = '::external:closed';
const REOPENED = '::external:reopened';

const refOf = (repoId: string, number: number) => `${repoId}#${number.toString()}`;
const cut = (text: string, max: number) => (text.length > max ? text.slice(0, max) : text);

const titleOf = (issue: Pick<IssueView, 'title' | 'number'>) =>
  cut(issue.title.trim(), TASK_LIMITS.titleMax) || `#${issue.number.toString()}`;

export function importedTask(
  deps: DevelopmentDeps,
  repoId: string,
  number: number,
): TaskRow | undefined {
  const { reads } = deps.board;
  const ref = refOf(repoId, number);
  return reads.imported('github', ref) ?? reads.imported('gitlab', ref);
}

function addComments(
  deps: DevelopmentDeps,
  tx: WriteTx,
  taskId: string,
  comments: IssueView['comments'],
): void {
  const known = new Set(deps.board.reads.externalComments(taskId));
  for (const { id, author, body, at } of comments.slice(-COMMENTS)) {
    if (known.has(id) || !body.trim()) continue;
    const external = { author, id, at: Date.parse(at) };
    const text = cut(body, TASK_LIMITS.commentMax);
    deps.board.writes.log(tx, taskId, { code: '::comment', text, external }, systemWriter());
  }
}

/** Follows the open or closed state upstream. The history remembers what upstream said last. */
function follow(
  deps: DevelopmentDeps,
  tx: WriteTx,
  task: TaskRow,
  state: IssueView['state'],
  cause: { dedupKey: string; seq: number },
): void {
  const was = deps.board.reads.upstreamState(task.id);
  if (was === state) return;
  const code = state === 'closed' ? CLOSED : REOPENED;
  if (isClosed(task.status) === (state === 'closed')) {
    deps.board.writes.log(tx, task.id, { code }, systemWriter());
    return;
  }
  const target = firstOf(tx, state === 'closed' ? 'done' : 'planned');
  const move = {
    state: target,
    cause: 'external' as const,
    code,
    via: { trigger: 'external' as const, ...cause },
  };
  deps.board.writes.edit(tx, task.id, { move }, systemWriter());
}

/** Creates the task of an issue. The caller checked that there is none. */
export function createImported(
  deps: DevelopmentDeps,
  tx: WriteTx,
  issue: IssueView,
  input: { repoId: string; assignee: string | null },
): TaskRow {
  const { repoId, assignee } = input;
  const { source } = issue;
  if (source !== 'github' && source !== 'gitlab') throw new KodaError('forge.action_unsupported');
  const { writes, reads } = deps.board;
  const stored = deps.forge.issue(repoId, issue.number);
  const row = writes.create(
    tx,
    {
      title: titleOf(issue),
      description: cut(issue.body, TASK_LIMITS.descriptionMax),
      labels: issue.labels.map((label) => label.name),
      repoId,
      assignee,
      imported: {
        source,
        ref: refOf(repoId, issue.number),
        key: `#${issue.number.toString()}`,
        url: issue.url ?? missingUrl(),
        accountId: deps.forge.accountId(repoId),
        updatedAt: stored?.updatedAt ?? Date.parse(issue.createdAt),
      },
    },
    systemWriter(),
  );
  addComments(deps, tx, row.id, issue.comments);
  if (issue.state === 'closed')
    follow(deps, tx, row, 'closed', { dedupKey: `import:${row.id}`, seq: 0 });
  return reads.find(row.id) ?? row;
}

function missingUrl(): never {
  throw new KodaError('forge.not_found');
}

/** Copies what the forge now says about an imported issue. */
function update(
  deps: DevelopmentDeps,
  tx: WriteTx,
  task: TaskRow,
  issue: IssueFacts,
  cause: { dedupKey: string; seq: number },
): void {
  if (issue.updatedAt < (task.external_updated_at ?? 0)) return;
  const next = deps.board.writes.edit(
    tx,
    task.id,
    {
      title: titleOf(issue),
      description: cut(issue.body, TASK_LIMITS.descriptionMax),
      upstream: {
        updatedAt: issue.updatedAt,
        labels: issue.labels.map((label) => label.name),
      },
    },
    systemWriter(),
  );
  addComments(deps, tx, task.id, issue.comments);
  follow(deps, tx, next, issue.state, cause);
}

/**
 * A list of issues has no comments in it, so they are read once the change is stored. When that
 * fails, the next change of the issue brings them.
 */
async function readComments(
  deps: DevelopmentDeps,
  issue: Pick<IssueFacts, 'repoId' | 'number'>,
  signal: AbortSignal,
): Promise<void> {
  const { repoId, number } = issue;
  try {
    const { comments } = await deps.forge.readIssue(repoId, number, signal);
    if (signal.aborted) return;
    deps.db.write((tx) => {
      const task = importedTask(deps, repoId, number);
      if (task) addComments(deps, tx, task.id, comments);
    });
  } catch (error) {
    if (!signal.aborted)
      deps.warn('the comments of an issue were not read', {
        repoId,
        number,
        code: isKodaError(error) ? error.code : 'core.internal',
      });
  }
}

/** Follows the issues that became tasks, until the answer is called. */
export function consumeIssues(deps: DevelopmentDeps, events: WorkEvents): () => void {
  const stopped = new AbortController();
  events.consume({
    name: 'task-issues',
    events: ['issue.opened', 'issue.updated'],
    handle({ payload: { repoId, number, dedupKey }, seq }, tx) {
      const task = importedTask(deps, repoId, number);
      const issue = task && deps.forge.issue(repoId, number);
      if (!task || !issue) return;
      update(deps, tx, task, issue, { dedupKey, seq });
      if (issue.comments.length === 0 && issue.commentCount !== 0)
        tx.afterCommit(() => void readComments(deps, issue, stopped.signal));
    },
  });
  return () => {
    stopped.abort();
  };
}
