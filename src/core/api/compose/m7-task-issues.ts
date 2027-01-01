import type { Id } from '@koda/contracts/ids';
import type { CodeService } from '../../code';
import type { WriteTx } from '../../db';
import type { ConversationsModule } from '../../engine';
import type { ForgeDeps, IssueAssignment, IssueSource } from '../../forge';
import { KodaError } from '../../kernel';
import { writerOf, type TaskRow } from '../../work/board';
import type { Tasks } from './m7-tasks';
import type { Kernel } from './types';

/**
 * Assigning a forge issue to an agent (L20 §5.10, R4129): the task, its worktree, a coding session
 * there and the run, in this order. Every step finds what an earlier try left, so a retry goes on
 * from it.
 */

interface Parts {
  tasks(): Tasks;
  code(): { service: Pick<CodeService, 'createWorktree'>; forge: { issues: IssueSource } };
  conversations: ConversationsModule['service'];
}

interface Link {
  worktree_id: string | null;
  agent_id: string | null;
}

export function issueAssignments(
  k: Kernel,
  parts: Parts,
): Required<Pick<ForgeDeps, 'issues' | 'linked' | 'assignee'>> {
  const { conn } = k.db;
  const agent = conn.prepare('select state from agents where id = ?').pluck();
  const link = conn.prepare(
    `select agent_id, (select id from worktrees where id = worktree_id and state = 'ready')
        as worktree_id from issue_links where repo_id = ? and number = ?`,
  );
  const madeFor = conn
    .prepare(
      `select id from worktrees where task_id = ? and repo_id = ? and state = 'ready'
        order by created_at desc, id desc limit 1`,
    )
    .pluck();
  const session = conn
    .prepare(
      `select t.conversation_id from task_conversations t join conversations c on c.id = t.conversation_id
        where t.task_id = ? and t.agent_id = ? and c.worktree_id = ? and c.deleted_at is null
          and c.status <> 'archived'`,
    )
    .pluck();
  function requireAgent(id: string): void {
    const state = agent.get(id);
    if (state === undefined || state === 'deleting') throw new KodaError('agent.not_found');
    if (state === 'archived') throw new KodaError('agent.archived');
  }

  async function taskOf(input: IssueAssignment, signal: AbortSignal): Promise<TaskRow> {
    const { repoId, number } = input;
    const { issues } = parts.tasks().development;
    const known = issues.find(repoId, number);
    if (known) return known;
    const issue = await parts.code().forge.issues.read(repoId, number, signal);
    return k.db.write(
      (tx) => issues.find(repoId, number) ?? issues.create(tx, issue, { repoId, assignee: null }),
    );
  }

  function record(tx: WriteTx, input: IssueAssignment, taskId: string, worktreeId: string): void {
    tx.conn
      .prepare(
        `insert into issue_links (repo_id, number, task_id, agent_id, worktree_id, created_at)
         values (?, ?, ?, ?, ?, ?)
         on conflict (repo_id, number) do update set task_id = excluded.task_id,
           agent_id = excluded.agent_id, worktree_id = excluded.worktree_id`,
      )
      .run(input.repoId, input.number, taskId, input.agentId, worktreeId, k.clock.now());
    k.feed.append(tx, [
      { topic: 'issues', entityId: `${input.repoId}#${input.number.toString()}`, op: 'upsert' },
    ]);
  }

  /** The coding session of the agent in that worktree, which is then the task's conversation. */
  function openSession(tx: WriteTx, input: IssueAssignment, task: TaskRow, worktreeId: string) {
    record(tx, input, task.id, worktreeId);
    if (session.get(task.id, input.agentId, worktreeId) !== undefined) return;
    const { id } = parts.conversations.create(
      {
        kind: 'session',
        worktreeId,
        agentIds: [input.agentId],
        title: `#${input.number.toString()} ${input.title}`.slice(0, 200),
        taskId: task.id as Id<'tsk'>,
        origin: 'task',
      },
      tx,
    );
    tx.conn
      .prepare(
        `insert into task_conversations (task_id, agent_id, conversation_id) values (?, ?, ?)
         on conflict (task_id, agent_id) do update set conversation_id = excluded.conversation_id`,
      )
      .run(task.id, input.agentId, id);
  }

  return {
    issues: {
      async assign(input, signal) {
        requireAgent(input.agentId);
        const caller = { principal: input.principal, clientId: 'issue-assignment', signal };
        const task = await taskOf(input, signal);
        const used = (link.get(input.repoId, input.number) as Link | undefined)?.worktree_id;
        const existing = used ?? (madeFor.get(task.id, input.repoId) as string | undefined);
        const worktreeId =
          existing ??
          (
            await parts.code().service.createWorktree(
              {
                repoId: input.repoId as Id<'rep'>,
                from: { issue: input.number },
                agentId: input.agentId as Id<'agt'>,
                taskId: task.id as Id<'tsk'>,
              },
              caller,
            )
          ).value.id;
        // Kept apart from the start below: when the run cannot start, the session stays.
        k.db.write((tx) => openSession(tx, input, task, worktreeId));
        parts.tasks().assign(task.id, input.agentId, writerOf(input.principal));
        return { taskId: task.id, worktreeId };
      },
    },
    assignee: (repoId, number) =>
      parts.tasks().development.issues.find(repoId, number)?.assignee_agent_id ?? undefined,
    linked(repoId, number) {
      const { board, development } = parts.tasks();
      return development.tasksOfPull(repoId, number).flatMap((id) => {
        const task = board.reads.find(id);
        return task ? [{ kind: 'task' as const, id, title: task.title }] : [];
      });
    },
  };
}
