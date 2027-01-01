import type { WriteTx } from '../db';
import type { InboxContext } from './context';
import type { InboxMatch } from './ports';
import { hasRow } from './producers/keys';

/** Its needs-you row is still there, so the user still has to decide. */
export const PENDING = 'exists (select 1 from needs_you n where n.key = inbox_items.needs_you_key)';

/** The unread items a match means, and the values its condition reads. */
function conditionOf(match: InboxMatch): [sql: string, values: Record<string, string | null>] {
  if ('approvalId' in match) return ['approval_id = @value', { value: match.approvalId }];
  if ('reconnectHref' in match)
    return [
      `kind = 'failed' and href = @value
         and title_key in ('inbox.mcp_auth_required', 'inbox.account_expired')`,
      { value: match.reconnectHref },
    ];
  if ('needsYouKey' in match) return ['needs_you_key = @value', { value: match.needsYouKey }];
  if ('coalesceKey' in match) return ['coalesce_key = @value', { value: match.coalesceKey }];
  if ('formsOfRun' in match)
    return [
      "kind = 'decision' and coalesce_key like @value escape '\\'",
      { value: `input:${match.formsOfRun.replace(/[\\%_]/g, '\\$&')}:%` },
    ];
  if ('outdated' in match)
    return [
      "needs_you_key = @value and kind = 'failed' and variant is not @variant",
      { value: match.outdated, variant: match.now },
    ];
  if ('page' in match)
    return [
      `(href = @value or substr(href, 1, length(@value) + 1) in (@value || '?', @value || '/'))
         and not ${PENDING}`,
      { value: match.page },
    ];
  return [`${hasRow('needs_you_key')} and not ${PENDING}`, {}];
}

/** `InboxResolver.resolve`: reads the unread items out of the inbox when their subject is gone. */
export function resolveItems(
  ctx: InboxContext,
  match: InboxMatch,
  resolution: string,
  tx: WriteTx,
): string[] {
  const [sql, values] = conditionOf(match);
  const ids = tx.conn
    .prepare(
      `update inbox_items set read_at = @now,
         resolved_option_id = case when kind = 'decision' then coalesce(resolved_option_id, @resolution)
           else resolved_option_id end
       where read_at is null and ${sql} returning id`,
    )
    .pluck()
    .all({ now: ctx.clock.now(), resolution, ...values }) as string[];
  if (ids.length > 0) ctx.changed(tx, ids);
  return ids;
}
