import type { Migration } from './types';

/** Which task, agent and worktree took a forge issue in Koda (L20 §2). */
export const issueLinks: Migration = {
  id: '20261225000400_issue_links',
  sql: `
CREATE TABLE issue_links (
  repo_id     TEXT    NOT NULL REFERENCES repos (id) ON DELETE CASCADE,
  number      INTEGER NOT NULL CHECK (number > 0),
  task_id     TEXT    NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  agent_id    TEXT    REFERENCES agents (id) ON DELETE SET NULL,
  worktree_id TEXT    REFERENCES worktrees (id) ON DELETE SET NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (repo_id, number)
) STRICT;
CREATE INDEX issue_links_task ON issue_links (task_id);
CREATE INDEX issue_links_agent ON issue_links (agent_id);
CREATE INDEX issue_links_worktree ON issue_links (worktree_id);
`,
};
