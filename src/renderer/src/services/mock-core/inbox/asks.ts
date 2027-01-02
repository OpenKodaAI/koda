import type { Approval } from '@koda/contracts/entities/approval';
import type { InboxItem } from '@koda/contracts/entities/inbox';
import { approvalAbout } from '../../views/approvals';
import type { MockContext } from '../handlers/types';
import { agentName } from './names';
import type { InboxRow } from './rows';

/**
 * The requests of the inbox as the Core tells them (L25 §5.2.2, §5.5): in words, one item for each
 * agent in a conversation, and gone once they were answered.
 */

const OPEN = { id: 'open', labelKey: 'inbox.action.open' } as const;
const NAMING = new Set(['run', 'change', 'delete', 'read', 'open', 'send', 'fill', 'tool']);
const FILES: Partial<Record<Approval['classes'][number], string>> = {
  write: 'change',
  delete: 'delete',
  read: 'read',
};

export const approvalKey = (row: Approval) =>
  row.blocking && row.runId ? `run:${row.runId}` : `apr:${row.id}`;
export const approvalItemId = (row: Approval) => `inb_${row.id.slice(4)}` as const;

export const chatHref = (row: Pick<Approval, 'conversationId' | 'messageId'>, message = true) =>
  !row.conversationId
    ? '/inbox'
    : row.messageId && message
      ? `/chat/${row.conversationId}?message=${row.messageId}`
      : `/chat/${row.conversationId}`;

/** What is asked, and the command, the file or the site it is about when it has one. */
function asked(row: Approval): [about: string, title?: string] {
  const { toolName, target, classes } = row;
  const about = approvalAbout(row.details.rows, toolName);
  if (about === 'fill') return ['fill', target ?? ''];
  if (about) return [about];
  if (row.kind !== 'tool') return [row.kind];
  if (toolName === 'shell') return ['run', target ?? ''];
  const file = classes.length === 1 && classes[0] ? FILES[classes[0]] : undefined;
  if (file && target) return [file, target.split(/[\\/]/).at(-1) ?? target];
  return ['tool', (toolName ?? '').replaceAll(/[_\-.]+/g, ' ')];
}

/** The title of one request, also on the needs-you list. */
export function approvalTitle(ctx: MockContext, row: Approval): InboxItem['title'] {
  const demo = ctx.state.inbox.texts.get(row.id)?.title;
  if (demo) return demo;
  const [about, title] = asked(row);
  const agent = agentName(ctx, row.agentId);
  if (!NAMING.has(about)) return { key: `inbox.decision.${about}`, params: { agent } };
  return title
    ? { key: `inbox.decision.${about}`, params: { agent, title } }
    : { key: `inbox.decision.${about}_any`, params: { agent } };
}

const ids = (row: Approval) => ({
  ...(row.runId ? { runId: row.runId } : {}),
  ...(row.messageId ? { messageId: row.messageId } : {}),
  approvalId: row.id,
});

/** The open requests of one agent in one conversation, oldest first. */
function askRow(ctx: MockContext, rows: readonly Approval[]): InboxRow[] {
  const [first] = rows;
  const newest = rows.at(-1);
  if (!first || !newest) return [];
  const title = approvalTitle(ctx, first);
  const common = {
    id: approvalItemId(first),
    kind: 'decision',
    href: chatHref(first),
    at: newest.requestedAt,
    read: false,
    ...(first.agentId ? { agentId: first.agentId } : {}),
    actions: [OPEN],
  } satisfies Partial<InboxItem>;
  const count = rows.length;
  const item: InboxItem =
    count > 1
      ? {
          ...common,
          title: {
            key: 'inbox.decision.many',
            params: { agent: agentName(ctx, first.agentId), count },
          },
          body: title,
          count,
        }
      : {
          ...common,
          title,
          body: null,
          count,
          ...ids(first),
          ...ctx.state.inbox.texts.get(first.id),
          decision: { approvalId: first.id, options: first.options },
        };
  return [{ key: approvalKey(first), item }];
}

/** The failure that takes the place of a request nobody answered in time (L25 §5.2). */
function expiredRow(ctx: MockContext, row: Approval): InboxRow {
  return {
    key: approvalKey(row),
    item: {
      id: approvalItemId(row),
      kind: 'failed',
      variant: 'approval-expired',
      title: { key: 'inbox.approval_expired', params: { agent: agentName(ctx, row.agentId) } },
      body: null,
      href: chatHref(row, false),
      count: 1,
      at: row.requestedAt,
      read: false,
      ...(row.agentId ? { agentId: row.agentId } : {}),
      ...ids(row),
      actions: [
        { id: 'retry', labelKey: 'inbox.action.retry' },
        { id: 'continue-without', labelKey: 'inbox.action.continue_without' },
        { id: 'stop', labelKey: 'inbox.action.stop' },
      ],
    },
  };
}

export function approvalRows(ctx: MockContext): InboxRow[] {
  const visible = ctx.sim.approvals.visible(ctx.sim.runs.active());
  const groups = new Map<string, Approval[]>();
  const open = visible
    .filter((row) => row.state === 'pending')
    .sort((a, b) => Date.parse(a.requestedAt) - Date.parse(b.requestedAt));
  for (const row of open) {
    const place = row.conversationId ? `${row.conversationId}:${row.agentId ?? ''}` : row.id;
    groups.set(place, [...(groups.get(place) ?? []), row]);
  }
  return [
    ...[...groups.values()].flatMap((rows) => askRow(ctx, rows)),
    ...visible.filter((row) => row.state === 'expired').map((row) => expiredRow(ctx, row)),
  ];
}
