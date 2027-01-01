import { TASK_LIMITS } from '@koda/contracts/entities/tasks';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { firstOf, statesInOrder, systemWriter, trackerLabels, type TaskRow } from '../board';
import { mergeComments } from './comments';
import type { SyncCtx } from './context';
import { startOfDay } from './due';
import {
  descriptionOf,
  FIELDS,
  hashesOf,
  isClipped,
  titleOf,
  valuesOf,
  type Agreed,
} from './fields';
import type { LinkRow } from './links';
import { boardStateOf } from './mapping';
import type { LinkedSource, UpstreamIssue } from './ports';

/** An issue as a new task (L17 §5.10.2). Its words are a third party's, and it starts nothing. */

const COMMENTS = 20;

function assigneeOf(ctx: SyncCtx, link: LinkRow | null, issue: UpstreamIssue): string | null {
  const mapped = issue.assignee ? link?.assignee_map[issue.assignee.id] : undefined;
  const chosen = [mapped, link?.default_assignee_agent_id].find((id) => {
    const agent = typeof id === 'string' ? ctx.agents.get(id) : undefined;
    return agent !== undefined && !agent.archived;
  });
  return chosen ?? null;
}

export function createImported(
  ctx: SyncCtx,
  tx: WriteTx,
  input: {
    source: LinkedSource;
    accountId: string;
    link: LinkRow | null;
    issue: UpstreamIssue;
    /** The agent the user picked. */
    assignee?: string | undefined;
  },
): TaskRow {
  const { source, accountId, link, issue } = input;
  const names = [...new Set(trackerLabels(issue.labels))];
  const board = statesInOrder(tx);
  const placed = boardStateOf(source, issue.state, link?.state_map, board);
  const agreed: Agreed = {
    ...hashesOf(source, valuesOf(issue, trackerLabels)),
    ...(placed === undefined ? {} : { placed }),
    names,
    kept: names.slice(0, TASK_LIMITS.labels),
    scope: issue.scopeId,
    clipped: isClipped(issue.description),
  };
  const due = issue.due === null ? null : startOfDay(issue.due, ctx.zone());
  const row = ctx.board.writes.create(
    tx,
    {
      title: titleOf(issue.title) || issue.key,
      description: descriptionOf(issue.description),
      stateId: placed ?? firstOf(tx, 'planned').id,
      priority: issue.priority,
      labels: names.slice(0, TASK_LIMITS.labels),
      assignee: input.assignee ?? assigneeOf(ctx, link, issue),
      ...(due === null ? {} : { dueAt: due }),
      imported: {
        source,
        ref: issue.ref,
        key: issue.key,
        url: issue.url,
        accountId,
        updatedAt: issue.updatedAt,
        columns: {
          external_link_id: link?.id ?? null,
          external_state_id: issue.state.id,
          external_assignee: issue.assignee && JSON.stringify(issue.assignee),
          external_hashes: JSON.stringify(agreed),
          external_field_times: JSON.stringify(
            Object.fromEntries(
              FIELDS.map((field) => [field, issue.times[field] ?? issue.updatedAt]),
            ),
          ),
        },
      },
    },
    systemWriter(),
  );
  mergeComments(ctx, tx, null, row.id, { comments: issue.comments.slice(-COMMENTS) });
  return row;
}

export function alreadyImported(task: Pick<TaskRow, 'id'>): KodaError {
  return new KodaError('tasks.already_imported', { params: { taskId: task.id } });
}

/** Whether an address is one of the site that the issue came from. A key alone names no site. */
export function isOfSite(ref: string, issue: Pick<UpstreamIssue, 'url'>): boolean {
  if (!/^https:/i.test(ref.trim())) return true;
  const asked = new URL(ref.trim());
  const found = new URL(issue.url);
  if (asked.host !== found.host) return false;
  // Every Linear workspace has the same host, and its name comes first.
  const workspace = (url: URL) => url.pathname.split('/')[1]?.toLowerCase();
  return found.host !== 'linear.app' || workspace(asked) === workspace(found);
}
