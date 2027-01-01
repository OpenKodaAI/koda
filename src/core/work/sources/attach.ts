import type { WriteTx } from '../../db';
import type { TaskRow } from '../board';
import type { SyncCtx } from './context';
import { agreedOf } from './fields';
import type { LinkRow } from './links';
import { mergeIssue } from './merge';
import type { NoteStore } from './notes';
import { isKeyRef, refParts, type UpstreamIssue } from './ports';

/** How tasks of a tracker come to a link that is newer than they are (L17 §5.10.2, §5.10.7). */

/**
 * A new link takes the tasks that were imported one by one, and those that an earlier link of the
 * same team or project left behind. A task known by its key alone names no site, so it only comes
 * back when the user imports the issue again.
 */
export function adopt(
  ctx: SyncCtx,
  tx: WriteTx,
  notes: NoteStore,
  link: LinkRow,
  siteId: string,
): void {
  const { single, detached } = ctx.board.reads.external;
  const here = (row: TaskRow) => agreedOf(row.external_hashes).scope === link.scope_id;
  for (const row of single(link.source, link.account_id))
    if (here(row)) ctx.board.writes.external.remember(tx, row.id, { external_link_id: link.id });
  const back = detached(link.source).filter(({ external_ref: ref, ...row }) => {
    const known =
      ref !== null && !isKeyRef(ref) && siteId !== '' && refParts(ref).siteId === siteId;
    return known && here({ ...row, external_ref: ref });
  });
  for (const row of back)
    ctx.board.writes.external.remember(tx, row.id, {
      external_link_id: link.id,
      external_account_id: link.account_id,
    });
  if (back.length > 0) notes.readAgain(tx, link.account_id, [link.id]);
}

/** The user imports an issue whose task lost its link. */
export function reattach(
  ctx: SyncCtx,
  tx: WriteTx,
  task: TaskRow,
  to: { accountId: string; link: LinkRow | null; issue: UpstreamIssue },
): void {
  ctx.board.writes.external.remember(tx, task.id, {
    external_link_id: to.link?.id ?? null,
    external_account_id: to.accountId,
  });
  const now = ctx.board.reads.find(task.id);
  if (now) mergeIssue(ctx, tx, { link: to.link, task: now, issue: to.issue });
}
