import type { NeedsYouItem } from '@koda/contracts/entities/inbox';
import type { MockContext } from '../handlers/types';
import { fail } from '../kernel';
import { approvalItemId, approvalKey, approvalTitle, chatHref } from './asks';
import { takenPages, takeoverItemId, takeoverTitle } from './computer-rows';
import { deferredNeeds } from './deferred';
import { heldPushes, heldSince, heldTasks } from './pushes';
import { agentName, pushItemId, pushKey, pushTitle } from './rows';

function approvals(ctx: MockContext): NeedsYouItem[] {
  return ctx.sim.approvals.visible(ctx.sim.runs.active()).map((row): NeedsYouItem => {
    const expired = row.state === 'expired';
    return {
      key: approvalKey(row),
      reason: expired ? 'expired' : 'approval',
      runId: row.runId,
      approvalId: expired ? null : row.id,
      agentId: row.agentId,
      conversationId: row.conversationId,
      taskId: null,
      inboxItemId: expired ? approvalItemId(row) : null,
      title: expired
        ? { key: 'inbox.approval_expired', params: { agent: agentName(ctx, row.agentId) } }
        : approvalTitle(ctx, row),
      href: chatHref(row, !expired),
      pendingSince: row.requestedAt,
      expiresAt: expired ? null : row.expiresAt,
    };
  });
}

function pushes(ctx: MockContext): NeedsYouItem[] {
  return heldTasks(ctx.state.work).map((row) => ({
    key: pushKey(row),
    reason: 'push',
    runId: null,
    approvalId: null,
    agentId: null,
    conversationId: null,
    taskId: row.task.id,
    inboxItemId: pushItemId(row),
    title: pushTitle(row),
    href: `/tasks/${row.task.id}`,
    pendingSince: heldSince(heldPushes(row)),
    expiresAt: null,
  }));
}

function takeovers(ctx: MockContext): NeedsYouItem[] {
  return takenPages(ctx).map((view) => ({
    key: `run:${view.runId}`,
    reason: 'input',
    runId: view.runId,
    approvalId: null,
    agentId: view.agentId,
    conversationId: view.conversationId,
    taskId: null,
    inboxItemId: takeoverItemId(view.runId),
    title: takeoverTitle(ctx, view),
    href: `/chat/${view.conversationId}`,
    pendingSince: view.takeover.requestedAt,
    expiresAt: view.takeover.expiresAt,
  }));
}

/**
 * What waits for the person, as the Core projects it (L25 §5.13), oldest first: an approval that
 * blocks a run shares that run's row (`run:<id>`), any other has its own (`apr:<id>`), held
 * changes have one per task (`push:<id>`), and a call of a host has its own (`home:<id>`).
 */
export function needsYou(ctx: MockContext): NeedsYouItem[] {
  return [...approvals(ctx), ...takeovers(ctx), ...pushes(ctx), ...deferredNeeds(ctx)].sort(
    (a, b) => Date.parse(a.pendingSince) - Date.parse(b.pendingSince) || (a.key < b.key ? -1 : 1),
  );
}

const NEEDS_YOU_LIMIT_DEFAULT = 50;
const NEEDS_YOU_LIMIT_MAX = 100;

/** The Core's cursor: base64url of `[pendingSince as epoch ms, key]` (`core/inbox/needs-you`). */
function decodeCursor(text: string): [number, string] {
  try {
    const parsed: unknown = JSON.parse(atob(text.replace(/-/g, '+').replace(/_/g, '/')));
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === 'number' &&
      typeof parsed[1] === 'string'
    )
      return [parsed[0], parsed[1]];
  } catch {
    // fall through
  }
  return fail('rpc.invalid_input', 'cursor');
}

function encodeCursor(row: NeedsYouItem): string {
  return btoa(JSON.stringify([Date.parse(row.pendingSince), row.key]))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/** `needsYou.list`: oldest first, `limit` rows (default 50, at most 100), a cursor to the next. */
export function listNeedsYou(
  ctx: MockContext,
  input: { limit?: unknown; cursor?: unknown },
): { items: NeedsYouItem[]; nextCursor: string | null } {
  const limit = Math.min(
    typeof input.limit === 'number' ? input.limit : NEEDS_YOU_LIMIT_DEFAULT,
    NEEDS_YOU_LIMIT_MAX,
  );
  let rows = needsYou(ctx);
  if (typeof input.cursor === 'string') {
    const [since, key] = decodeCursor(input.cursor);
    rows = rows.filter((row) => {
      const at = Date.parse(row.pendingSince);
      return at > since || (at === since && row.key > key);
    });
  }
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return { items: page, nextCursor: rows.length > limit && last ? encodeCursor(last) : null };
}
