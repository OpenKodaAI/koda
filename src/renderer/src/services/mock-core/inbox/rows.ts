import type { InboxAction, InboxItem } from '@koda/contracts/entities/inbox';
import type { RunView } from '@koda/contracts/entities/session';
import type { MockContext } from '../handlers/types';
import { fixtureId } from '../kernel';
import type { TaskRow } from '../work/rows';
import { approvalRows } from './asks';
import { computerRows } from './computer-rows';
import { deferredRows } from './deferred';
import { agentName } from './names';
import { heldPushes, heldSince, heldTasks } from './pushes';

export { agentName };

/** An item with the needs-you row it stands for (`run:`, `apr:` or `push:`, L25 §5.13). */
export interface InboxRow {
  item: InboxItem;
  key?: string;
}

/** Vendor names, the same in every language. */
const VENDOR: Record<TaskRow['task']['source'], string> = {
  koda: 'Koda',
  github: 'GitHub',
  gitlab: 'GitLab',
  linear: 'Linear',
  jira: 'Jira',
};

const ACTION = {
  open: { id: 'open', labelKey: 'inbox.action.open' },
  retry: { id: 'retry', labelKey: 'inbox.action.retry' },
  sendAll: { id: 'send-all', labelKey: 'inbox.action.send_all' },
  discardAll: { id: 'discard-all', labelKey: 'inbox.action.discard_all' },
} as const satisfies Record<string, InboxAction>;

export const pushKey = (row: TaskRow) => `push:${row.task.id}`;
export const pushItemId = (row: TaskRow) => fixtureId('inb', `push:${row.task.id}`);

export const pushTitle = ({ task }: TaskRow): InboxItem['title'] => ({
  key: 'inbox.task_push_pending',
  params: { key: task.key, source: VENDOR[task.source] },
});

/** One decision per task with held changes. It leaves once they were decided. */
function pushRows(ctx: MockContext): InboxRow[] {
  return heldTasks(ctx.state.work).map((row): InboxRow => {
    const held = heldPushes(row);
    return {
      key: pushKey(row),
      item: {
        id: pushItemId(row),
        kind: 'decision',
        variant: 'task-push',
        title: pushTitle(row),
        body: null,
        href: `/tasks/${row.task.id}`,
        count: held.length,
        at: heldSince(held),
        read: false,
        taskId: row.task.id,
        actions: [ACTION.sendAll, ACTION.discardAll, ACTION.open],
      },
    };
  });
}

/** The last run of a conversation, when it failed (`failed:<cnv>` is one item, L25 §5.5). */
function failedRows(ctx: MockContext): InboxRow[] {
  return ctx.sim.sessions.all().flatMap((log): InboxRow[] => {
    const run: RunView | undefined = log.runs.at(-1);
    if (run?.state !== 'failed') return [];
    return [
      {
        item: {
          id: fixtureId('inb', `failed:${run.id}`),
          kind: 'failed',
          variant: 'run-failed',
          title: { key: 'inbox.run_failed', params: { agent: agentName(ctx, run.agentId) } },
          body: run.error?.message ?? null,
          href: `/chat/${run.conversationId}`,
          count: 1,
          at: run.endedAt ?? run.queuedAt,
          read: false,
          agentId: run.agentId,
          runId: run.id,
          ...(run.inputMessageId ? { messageId: run.inputMessageId } : {}),
          actions: run.inputMessageId ? [ACTION.retry, ACTION.open] : [ACTION.open],
        },
      },
    ];
  });
}

/** Every item that was not cleared, snoozed ones too, with what the person did with it. */
export function inboxRows(ctx: MockContext): InboxRow[] {
  const { inbox } = ctx.state;
  const now = ctx.kernel.now();
  const rows: InboxRow[] = [
    ...approvalRows(ctx),
    ...pushRows(ctx),
    ...failedRows(ctx),
    ...computerRows(ctx),
    ...deferredRows(ctx),
    ...inbox.items.map((item) => ({ item })),
  ];
  const kept = rows.filter((row) => row.key !== undefined || !inbox.cleared.has(row.item.id));
  return kept.map((row) => {
    const { item } = row;
    const until = inbox.snoozes.get(item.id) ?? 0;
    return {
      ...row,
      item: {
        ...item,
        read: isPending(row) ? false : (inbox.read.get(item.id) ?? item.read),
        ...(until > now ? { snoozedUntil: new Date(until).toISOString() } : {}),
      },
    };
  });
}

/** A decision that waits cannot be marked read (L25 §4.1). */
export const isPending = (row: InboxRow) => row.item.kind === 'decision' && row.key !== undefined;
