import { ApprovalAnswerSchema, type Approval } from '@koda/contracts/entities/approval';
import {
  InboxItemSchema,
  type InboxDecision,
  type InboxFilter,
  type InboxItem,
} from '@koda/contracts/entities/inbox';
import type { Principal } from '@koda/contracts/principal';
import { MessageParamsSchema } from '@koda/contracts/schemas/error';
import { keyText, rawText, type Text } from '@koda/contracts/text';
import { KodaError, toIso } from '../kernel';
import { actionsOf } from './actions';
import { callOfKey } from './producers/keys';

/** `inbox_items` rows (L25 §2.2) and the SQL shared by the queries and commands. */

export interface InboxRow {
  id: string;
  kind: string;
  variant: string | null;
  title_key: string;
  title_params: string;
  body_key: string | null;
  body_params: string;
  body_text: string | null;
  detail: string | null;
  agent_id: string | null;
  href: string;
  source: string | null;
  count: number;
  at: number;
  read_at: number | null;
  snoozed_until: number | null;
  coalesce_key: string | null;
  /** The reason of its needs-you row, while that is there. */
  reason: string | null;
  /** 1 while its run gave the last answer of the conversation, so a retry takes nothing away. */
  last_answer: number;
  /** `runs.runtime` of the item's run. */
  runtime: string | null;
  message_id: string | null;
  run_id: string | null;
  approval_id: InboxDecision['approvalId'] | null;
  task_id: string | null;
  resolved_option_id: string | null;
}

/** The approval of an item, when it is still kept. */
export type ApprovalLookup = (
  id: string,
  viewer?: Principal,
) => Pick<Approval, 'state' | 'options'> | undefined;

/** The call that a deferred item is about, while it waits and the viewer may decide it. */
export type DeferredLookup = (
  callId: string,
  viewer?: Principal,
) => NonNullable<InboxItem['deferred']> | undefined;

/** What an item shows of the rows of others. */
export interface Lookups {
  approval: ApprovalLookup;
  deferred: DeferredLookup;
}

const DEFERRED: ReadonlySet<string | null> = new Set(['deferred-write', 'deferred-worker']);

/**
 * As `runs.retry` reads it (L06 §5.7): on any other answer, and in a session that is no longer the
 * active one, it takes the later turns away.
 */
const LAST_ANSWER = `exists (
  select 1 from messages m where m.run_id = inbox_items.run_id and m.author_kind = 'agent'
    and m.branch = 'current' and m.status <> 'superseded'
    and exists (select 1 from sessions s where s.id = m.session_id and s.status = 'active')
    and not exists (
      select 1 from messages later where later.conversation_id = m.conversation_id
        and later.ord > m.ord and later.author_kind = 'agent' and later.branch = 'current'
        and later.status <> 'superseded'))`;

export const INBOX_COLUMNS = `id, kind, variant, title_key, title_params, body_key, body_params,
  body_text, detail, agent_id, coalesce_key, href, source, count, at, read_at, snoozed_until,
  settled_at, message_id,
  run_id, approval_id, task_id, resolved_option_id,
  (select reason from needs_you n where n.key = inbox_items.needs_you_key) as reason,
  case when variant = 'run-failed' then ${LAST_ANSWER} else 0 end as last_answer,
  (select runtime from runs where runs.id = inbox_items.run_id) as runtime`;

/** What it is about is not over (L25 §4.1). A settled item is in no list and no count. */
export const LIVE = 'settled_at is null';

/** Visible in lists and counts: live, and not snoozed now (a woken item keeps its past time). */
export const AWAKE = `(${LIVE} and (snoozed_until is null or snoozed_until <= @now))`;

/**
 * A `decision` still waiting on the user cannot be marked read (L25 §4.1). The needs-you projection
 * that defines "pending" is M7's; until then a decision is pending while it has a `needs_you_key`
 * and no `resolved_option_id`.
 */
export const NOT_PENDING_DECISION =
  "not (kind = 'decision' and needs_you_key is not null and resolved_option_id is null)";

/**
 * Kinds per filter (L25 §5.4). `needs-you` is the needs-you projection plus unread `review` items;
 * the projection arrives at M7, so at M1 it is `decision` and `review`, which is also what the
 * renderer's `unreadCounts` counts (AC 10). `notice` items appear under `all` only.
 */
export const FILTER_KINDS: Record<Exclude<InboxFilter, 'all'>, readonly string[]> = {
  'needs-you': ['decision', 'review'],
  mentions: ['mention'],
  finished: ['finished', 'automation'],
  failed: ['failed'],
};

/**
 * With the needs-you projection (M3, L25 §5.4): items whose `needs_you_key` is a projected row,
 * plus `review` items.
 */
const PROJECTED_NEEDS_YOU = `(needs_you_key in (select key from needs_you) or kind = 'review')`;

export function filterSql(filter: InboxFilter, projection = false): string {
  if (filter === 'all') return '1 = 1';
  if (filter === 'needs-you' && projection) return PROJECTED_NEEDS_YOU;
  return `kind in (${FILTER_KINDS[filter].map((kind) => `'${kind}'`).join(', ')})`;
}

/** L25 §5.4 urgency, lower first, for unread items. */
export const URGENCY_SQL = `case kind when 'decision' then 0 when 'failed' then 1
  when 'review' then 2 when 'mention' then 3 when 'finished' then 4 when 'automation' then 5
  else 6 end`;

function params(json: string) {
  const parsed = MessageParamsSchema.safeParse(JSON.parse(json));
  return parsed.success ? parsed.data : undefined;
}

function bodyOf(row: InboxRow): Text | null {
  if (row.body_key !== null) return keyText(row.body_key, params(row.body_params));
  if (row.body_text !== null) return rawText(row.body_text);
  return null;
}

function decisionOf(
  row: InboxRow,
  approvals: ApprovalLookup,
  viewer?: Principal,
): InboxDecision | undefined {
  if (row.kind !== 'decision' || row.approval_id === null) return undefined;
  const approval = approvals(row.approval_id, viewer);
  const answer = ApprovalAnswerSchema.safeParse(row.resolved_option_id);
  if (!approval || (approval.state !== 'pending' && !answer.success)) return undefined;
  return {
    approvalId: row.approval_id,
    options: approval.options,
    ...(answer.success ? { resolvedOptionId: answer.data } : {}),
  };
}

export function toInboxItem(
  row: InboxRow,
  now: number,
  lookups: Lookups,
  viewer?: Principal,
): InboxItem {
  const decision = decisionOf(row, lookups.approval, viewer);
  const callId = DEFERRED.has(row.variant) ? callOfKey(row.coalesce_key ?? '') : undefined;
  const deferred = callId === undefined ? undefined : lookups.deferred(callId, viewer);
  const parsed = InboxItemSchema.safeParse({
    id: row.id,
    kind: row.kind,
    ...(row.variant === null ? {} : { variant: row.variant }),
    title: keyText(row.title_key, params(row.title_params)),
    body: bodyOf(row),
    ...(row.detail === null ? {} : { detail: row.detail }),
    ...(row.agent_id === null ? {} : { agentId: row.agent_id }),
    href: row.href,
    ...(row.source === null ? {} : { source: row.source }),
    count: row.count,
    at: toIso(row.at),
    read: row.read_at !== null,
    ...(row.snoozed_until !== null && row.snoozed_until > now
      ? { snoozedUntil: toIso(row.snoozed_until) }
      : {}),
    ...(decision ? { decision } : {}),
    ...(row.run_id === null ? {} : { runId: row.run_id }),
    ...(row.message_id === null ? {} : { messageId: row.message_id }),
    ...(row.approval_id === null ? {} : { approvalId: row.approval_id }),
    ...(row.task_id === null ? {} : { taskId: row.task_id }),
    ...(deferred ? { deferred } : {}),
    actions: actionsOf(callId === undefined || deferred ? row : { ...row, reason: null }),
  });
  if (!parsed.success) {
    throw new KodaError('core.internal', { detail: `inbox row ${row.id} is invalid` });
  }
  return parsed.data;
}
