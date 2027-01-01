import type { Approval } from '@koda/contracts/entities/approval';
import type { InboxAction, InboxItem } from '@koda/contracts/entities/inbox';
import type { RunView } from '@koda/contracts/entities/session';
import { approvalAbout } from '../../views/approvals';
import type { MockContext } from '../handlers/types';
import { fixtureId } from '../kernel';
import type { TaskRow } from '../work/rows';
import { computerRows } from './computer-rows';
import { deferredRows } from './deferred';
import { agentName } from './names';
import { heldPushes, heldSince } from './pushes';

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
  without: { id: 'continue-without', labelKey: 'inbox.action.continue_without' },
  stop: { id: 'stop', labelKey: 'inbox.action.stop' },
  sendAll: { id: 'send-all', labelKey: 'inbox.action.send_all' },
  discardAll: { id: 'discard-all', labelKey: 'inbox.action.discard_all' },
} as const satisfies Record<string, InboxAction>;

export const approvalKey = (row: Approval) =>
  row.blocking && row.runId ? `run:${row.runId}` : `apr:${row.id}`;
export const approvalItemId = (row: Approval) => `inb_${row.id.slice(4)}` as const;
export const pushKey = (row: TaskRow) => `push:${row.task.id}`;
export const pushItemId = (row: TaskRow) => fixtureId('inb', `push:${row.task.id}`);

export const chatHref = (row: Pick<Approval, 'conversationId' | 'messageId'>, message = true) =>
  !row.conversationId
    ? '/inbox'
    : row.messageId && message
      ? `/chat/${row.conversationId}?message=${row.messageId}`
      : `/chat/${row.conversationId}`;

export const pushTitle = ({ task }: TaskRow): InboxItem['title'] => ({
  key: 'inbox.task_push_pending',
  params: { key: task.key, source: VENDOR[task.source] },
});

export function approvalTitle(ctx: MockContext, row: Approval): InboxItem['title'] {
  const asked = approvalAbout(row.details.rows, row.toolName);
  // Without a site the question about a sign-in has nothing to name.
  const about = asked === 'fill' && !row.target ? undefined : asked;
  return (
    ctx.state.inbox.texts.get(row.id)?.title ?? {
      key: `inbox.decision.${about ?? row.kind}`,
      params: {
        agent: agentName(ctx, row.agentId),
        title: (about === 'fill' ? row.target : row.toolName) ?? row.target ?? '',
      },
    }
  );
}

const ids = (row: Approval) => ({
  ...(row.agentId ? { agentId: row.agentId } : {}),
  ...(row.runId ? { runId: row.runId } : {}),
  ...(row.messageId ? { messageId: row.messageId } : {}),
  approvalId: row.id,
});

/** A request, or the failure that replaces it when nobody answered in time (L25 §5.2). */
function approvalRow(ctx: MockContext, row: Approval): InboxRow {
  const common = {
    id: approvalItemId(row),
    body: null,
    count: 1,
    at: row.requestedAt,
    ...ids(row),
  };
  if (row.state === 'expired')
    return {
      key: approvalKey(row),
      item: {
        ...common,
        kind: 'failed',
        variant: 'approval-expired',
        title: { key: 'inbox.approval_expired', params: { agent: agentName(ctx, row.agentId) } },
        href: chatHref(row, false),
        read: false,
        actions: [ACTION.retry, ACTION.without, ACTION.stop],
      },
    };
  const pending = row.state === 'pending';
  const decided = pending || row.answer !== null;
  return {
    ...(pending ? { key: approvalKey(row) } : {}),
    item: {
      ...common,
      kind: 'decision',
      title: approvalTitle(ctx, row),
      href: chatHref(row),
      ...ctx.state.inbox.texts.get(row.id),
      ...(decided
        ? {
            decision: {
              approvalId: row.id,
              options: row.options,
              ...(row.answer ? { resolvedOptionId: row.answer } : {}),
            },
          }
        : {}),
      read: !pending,
      actions: [ACTION.open],
    },
  };
}

function approvalRows(ctx: MockContext): InboxRow[] {
  const visible = new Set(ctx.sim.approvals.visible(ctx.sim.runs.active()).map((row) => row.id));
  return ctx.sim.approvals
    .list()
    .filter((row) => visible.has(row.id) || row.state === 'answered')
    .map((row) => approvalRow(ctx, row));
}

/** One decision per task with held changes; it stays as a read item once they were decided. */
function pushRows(ctx: MockContext): InboxRow[] {
  const { inbox, work } = ctx.state;
  return work.rows.flatMap((row): InboxRow[] => {
    const held = heldPushes(row);
    const at = held.length > 0 ? heldSince(held) : inbox.settled.get(row);
    if (!at) return [];
    const waiting = held.length > 0;
    return [
      {
        ...(waiting ? { key: pushKey(row) } : {}),
        item: {
          id: pushItemId(row),
          kind: 'decision',
          variant: 'task-push',
          title: pushTitle(row),
          body: null,
          href: `/tasks/${row.task.id}`,
          count: Math.max(1, held.length),
          at,
          read: !waiting,
          taskId: row.task.id,
          actions: waiting ? [ACTION.sendAll, ACTION.discardAll, ACTION.open] : [ACTION.open],
        },
      },
    ];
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

/** Every item, snoozed ones too, with what the person did with it. */
export function inboxRows(ctx: MockContext): InboxRow[] {
  const { inbox } = ctx.state;
  const now = ctx.kernel.now();
  const rows = [
    ...approvalRows(ctx),
    ...pushRows(ctx),
    ...failedRows(ctx),
    ...computerRows(ctx),
    ...deferredRows(ctx),
    ...inbox.items.map((item) => ({ item })),
  ];
  return rows.map((row) => {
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
