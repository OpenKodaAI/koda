import type { CoreInboxItem, InputOf } from '@/services';
import { legacyEntityId, legacyRoute } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';

export const FILTERS = ['all', 'needs-you', 'mentions', 'finished', 'failed'] as const;
export type InboxFilter = InputOf<'inbox.list'>['filter'];
export type InboxKind = CoreInboxItem['kind'];
export type InboxAction = NonNullable<CoreInboxItem['actions']>[number];
export type DecisionOption = NonNullable<CoreInboxItem['decision']>['options'][number];

/** An item with its texts in the person's language and the ids the routes use (L25 §9). */
export interface InboxEntry extends Omit<CoreInboxItem, 'title' | 'body' | 'agentId'> {
  title: string;
  body: string;
  agentId?: string;
  /** A decision nobody answered yet: the Core does not let it be marked read (L25 §4.1). */
  waiting: boolean;
}

const text = (value: CoreInboxItem['title']) =>
  'raw' in value ? value.raw : translateMessage(value);

/** Decisions without options in the item: a form, and a sign-in that a run waits for (L25 §5.2). */
const ASKS = new Set(['inbox.form', 'mcp.auth_required', 'integrations.account_expired']);
/** Several requests of one agent in one conversation, which are answered there (L25 §5.5). */
const MANY = 'inbox.decision.many';
const WAITS = new Set<InboxAction['id']>(['send-all', 'apply', 'run-now']);

function isWaiting(item: CoreInboxItem): boolean {
  if (item.kind !== 'decision' || item.read) return false;
  if (item.decision) return item.decision.resolvedOptionId === undefined;
  if ('key' in item.title && (ASKS.has(item.title.key) || item.title.key === MANY)) return true;
  return (item.actions ?? []).some((action) => WAITS.has(action.id));
}

export function toEntry(item: CoreInboxItem): InboxEntry {
  const { title, body, agentId, ...rest } = item;
  return {
    ...rest,
    title: text(title),
    body: body ? text(body) : '',
    href: legacyRoute(item.href),
    ...(agentId ? { agentId: legacyEntityId(agentId) } : {}),
    waiting: isWaiting(item),
    // That title says how many they are.
    ...('key' in title && title.key === MANY ? { count: 1 } : {}),
  };
}

export type InboxGroup = 'needs-you' | 'failed' | 'news' | 'earlier';

const groupOf = (row: InboxEntry): InboxGroup =>
  row.read
    ? 'earlier'
    : row.kind === 'decision'
      ? 'needs-you'
      : row.kind === 'failed'
        ? 'failed'
        : 'news';

/**
 * The rows under a heading each, in the order that the Core sends them (L25 §5.4: decisions, then
 * failures, then the rest, and the read ones last). A heading stands once per stretch of rows, so
 * the keyboard walks the list exactly as it is drawn.
 */
export function groupRows(rows: readonly InboxEntry[]): { id: InboxGroup; rows: InboxEntry[] }[] {
  const groups: { id: InboxGroup; rows: InboxEntry[] }[] = [];
  for (const row of rows) {
    const id = groupOf(row);
    const last = groups.at(-1);
    if (last?.id === id) last.rows.push(row);
    else groups.push({ id, rows: [row] });
  }
  return groups;
}

/**
 * Whether "Mark all read" would change something. Unread items come first and decisions before the
 * rest, so a list with more pages that starts with nothing but decisions can still hold one.
 */
export function canMarkAllRead(rows: readonly InboxEntry[], hasMore: boolean): boolean {
  if (rows.some((row) => !row.read && !row.waiting)) return true;
  return hasMore && rows.length > 0 && rows.every((row) => !row.read);
}

/** The id `step` rows away from `currentId`, clamped to the list. */
export function stepSelection(
  ids: readonly string[],
  currentId: string | undefined,
  step: number,
): string | undefined {
  if (!ids.length) return undefined;
  const index = currentId ? ids.indexOf(currentId) : -1;
  if (index < 0) return ids[0];
  return ids[Math.min(ids.length - 1, Math.max(0, index + step))];
}
