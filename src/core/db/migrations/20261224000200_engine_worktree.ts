import type { Migration } from './types';

export const engineWorktree: Migration = {
  id: '20261224000200_engine_worktree',
  sql: `
ALTER TABLE conversations ADD COLUMN worktree_id TEXT REFERENCES worktrees (id) ON DELETE SET NULL;
CREATE INDEX conversations_worktree ON conversations (worktree_id);
`,
};
