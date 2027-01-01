import type { Migration } from './types';

export const terminalsInit: Migration = {
  id: '20261224000400_terminals_init',
  sql: `
CREATE TABLE terminals (
  id                 TEXT    NOT NULL PRIMARY KEY,
  repo_id            TEXT    REFERENCES repos (id) ON DELETE SET NULL,
  worktree_id        TEXT    REFERENCES worktrees (id) ON DELETE SET NULL,
  host_id            TEXT,
  title              TEXT    NOT NULL,
  cwd                TEXT    NOT NULL,
  shell              TEXT    NOT NULL,
  kind               TEXT    NOT NULL CHECK (kind IN ('user','setup','archive','signin')),
  state              TEXT    NOT NULL CHECK (state IN ('starting','running','lost','reattaching','exited')),
  tmux_session       TEXT,
  exit_code          INTEGER,
  scrollback_blob_id TEXT    REFERENCES blobs (id) ON DELETE SET NULL,
  cols               INTEGER NOT NULL CHECK (cols BETWEEN 2 AND 1000),
  rows               INTEGER NOT NULL CHECK (rows BETWEEN 1 AND 500),
  created_at         INTEGER NOT NULL,
  last_output_at     INTEGER,
  CHECK (kind<>'signin' OR scrollback_blob_id IS NULL)
) STRICT;
CREATE INDEX terminals_worktree ON terminals (worktree_id);
CREATE INDEX terminals_repo ON terminals (repo_id);
CREATE INDEX terminals_scrollback ON terminals (scrollback_blob_id);
`,
};
