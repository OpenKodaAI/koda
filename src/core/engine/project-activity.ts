import type { ChangeFeed, WriteTx } from '../db';

// The open project embeds the checkout's sessions and run state, even for a read-only turn.
export function invalidateProject(feed: ChangeFeed, tx: WriteTx, conversationId: string) {
  const repoId = tx.conn
    .prepare(
      'select w.repo_id from conversations c join worktrees w on w.id = c.worktree_id where c.id = ?',
    )
    .pluck()
    .get(conversationId);
  if (typeof repoId === 'string')
    feed.append(tx, [{ topic: 'repos', entityId: repoId, op: 'invalidate' }]);
}
