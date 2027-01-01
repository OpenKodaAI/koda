import type { Migration } from './types';

/** L20 §5.4 per-checkout cleanup and L06 §5.13 retention of both checkpoint trees. */
export const codeRetention: Migration = {
  id: '20261224000600_code_retention',
  sql: `
ALTER TABLE worktrees ADD COLUMN keep_after_merge INTEGER NOT NULL DEFAULT 0 CHECK (keep_after_merge IN (0,1));
ALTER TABLE worktrees ADD COLUMN cleanup_resumed_at INTEGER;
ALTER TABLE checkpoints ADD COLUMN end_ref TEXT;
`,
};
