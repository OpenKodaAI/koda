import type { InboxFilter, InboxItem } from '@koda/contracts/entities/inbox';
import { INBOX_LATEST_DEFAULT, INBOX_LATEST_MAX } from '../inbox/limits';
import { inboxRows, isPending, type InboxRow } from '../inbox/rows';
import { fail, optionalKey, result, str } from '../kernel';
import { paginate } from './lists';
import type { MockContext, MockHandlers } from './types';

/** `inbox.*` (L25 §3, §4.1, §5.4, §5.7) over the rows of `inbox/rows.ts`. */

const MINUTE = 60_000;
const DEFAULT_SNOOZE = 180 * MINUTE;

const URGENCY: Record<InboxItem['kind'], number> = {
  decision: 0,
  failed: 1,
  review: 2,
  mention: 3,
  finished: 4,
  automation: 5,
  notice: 6,
};

const KINDS: Record<Exclude<InboxFilter, 'all' | 'needs-you'>, readonly InboxItem['kind'][]> = {
  mentions: ['mention'],
  finished: ['finished', 'automation'],
  failed: ['failed'],
};

function matches({ key, item }: InboxRow, filter: InboxFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'needs-you') return key !== undefined || item.kind === 'review';
  return KINDS[filter].includes(item.kind);
}

const awake = (row: InboxRow) => row.item.snoozedUntil === undefined;
const newest = (a: InboxRow, b: InboxRow) =>
  Date.parse(b.item.at) - Date.parse(a.item.at) || (a.item.id < b.item.id ? -1 : 1);

/** Unread first by urgency, then newest; read after, newest first. */
function byUrgency(a: InboxRow, b: InboxRow): number {
  if (a.item.read !== b.item.read) return a.item.read ? 1 : -1;
  const urgency = a.item.read ? 0 : URGENCY[a.item.kind] - URGENCY[b.item.kind];
  return urgency || newest(a, b);
}

function known(ctx: MockContext, id: string): InboxRow {
  return inboxRows(ctx).find((row) => row.item.id === id) ?? fail('rpc.not_found', id);
}

function snooze(input: Record<string, unknown>, ctx: MockContext) {
  const now = ctx.kernel.now();
  const requested =
    typeof input.until === 'string' ? Date.parse(input.until) : now + DEFAULT_SNOOZE;
  const duration = requested - now;
  if (!Number.isFinite(duration) || duration < 15 * MINUTE || duration > 7 * 24 * 60 * MINUTE)
    fail('inbox.snooze_range');
  const row = known(ctx, str(input, 'id'));
  const { id, approvalId } = row.item;
  const { inbox } = ctx.state;
  const expiresAt =
    isPending(row) && approvalId ? ctx.sim.approvals.get(approvalId).expiresAt : null;
  const until = expiresAt ? Math.min(requested, Date.parse(expiresAt)) : requested;
  inbox.snoozes.set(id, until);
  if (!isPending(row)) inbox.read.set(id, false);
  // A snoozed item comes back by time alone, so the lists are told when it does.
  ctx.kernel.timers.setTimeout(() => ctx.kernel.change('inbox', null), until - now);
  return result({ until: new Date(until).toISOString() }, ctx.kernel.change('inbox', id));
}

function mark(ctx: MockContext, rows: readonly InboxRow[], read: boolean) {
  const changed = rows.filter((row) => !isPending(row) && row.item.read !== read);
  for (const { item } of changed) ctx.state.inbox.read.set(item.id, read);
  const seq = changed.length > 0 ? ctx.kernel.change('inbox', null) : ctx.kernel.head;
  return result({ ok: true }, seq);
}

function counts(ctx: MockContext) {
  const unread = inboxRows(ctx).filter((row) => awake(row) && !row.item.read);
  const of = (filter: InboxFilter) => unread.filter((row) => matches(row, filter)).length;
  return {
    all: unread.length,
    needsYou: of('needs-you'),
    mentions: of('mentions'),
    finished: of('finished'),
    failed: of('failed'),
  };
}

/** Takes the read items of the filter out of the inbox, unless one still waits (L25 §3.2). */
function clear(input: Record<string, unknown>, ctx: MockContext) {
  const read = inboxRows(ctx).filter(
    (row) => awake(row) && row.item.read && row.key === undefined && matches(row, filterOf(input)),
  );
  for (const { item } of read) ctx.state.inbox.cleared.add(item.id);
  const seq = read.length > 0 ? ctx.kernel.change('inbox', null) : ctx.kernel.head;
  return result({ ok: true }, seq);
}

const once =
  (path: string, run: (input: Record<string, unknown>, ctx: MockContext) => unknown) =>
  (input: Record<string, unknown>, ctx: MockContext) =>
    ctx.kernel.once(optionalKey(input), path, () => run(input, ctx));

const filterOf = (input: Record<string, unknown>) => str(input, 'filter') as InboxFilter;

export const inboxHandlers: MockHandlers = {
  'inbox.list': (input, ctx) =>
    paginate(
      inboxRows(ctx)
        .filter(
          (row) =>
            awake(row) &&
            matches(row, filterOf(input)) &&
            (input.showRead !== false || !row.item.read),
        )
        .sort(byUrgency)
        .map((row) => row.item),
      input,
      50,
      100,
    ),
  'inbox.counts': (_input, ctx) => counts(ctx),
  'inbox.latest': (input, ctx) =>
    inboxRows(ctx)
      .filter(awake)
      .sort((a, b) => newest(a, b))
      .slice(
        0,
        Math.min(
          typeof input.count === 'number' ? input.count : INBOX_LATEST_DEFAULT,
          INBOX_LATEST_MAX,
        ),
      )
      .map((row) => row.item),
  'inbox.markRead': once('inbox.markRead', (input, ctx) => {
    const ids = Array.isArray(input.ids) ? input.ids : [];
    const rows = inboxRows(ctx).filter((row) => ids.includes(row.item.id));
    return mark(ctx, rows, input.read === true);
  }),
  'inbox.markAllRead': once('inbox.markAllRead', (input, ctx) =>
    mark(
      ctx,
      inboxRows(ctx).filter((row) => awake(row) && matches(row, filterOf(input))),
      true,
    ),
  ),
  'inbox.clear': once('inbox.clear', clear),
  'inbox.snooze': once('inbox.snooze', snooze),
  'inbox.unsnooze': once('inbox.unsnooze', (input, ctx) => {
    const { id } = known(ctx, str(input, 'id')).item;
    const had = ctx.state.inbox.snoozes.delete(id);
    return result({ ok: true }, had ? ctx.kernel.change('inbox', id) : ctx.kernel.head);
  }),
};
