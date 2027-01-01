import type { Migration } from './types';

/**
 * Linear teams and Jira projects linked to the board (L17 §2.2.1). Created before `tasks`, which
 * points at it. A link goes with its account, after the task module released its tasks.
 */
export const taskSources: Migration = {
  id: '20261225000100_task_sources',
  sql: `
CREATE TABLE task_source_links (
  id                        TEXT    NOT NULL PRIMARY KEY,
  source                    TEXT    NOT NULL CHECK (source IN ('linear', 'jira')),
  account_id                TEXT    NOT NULL REFERENCES integration_accounts (id) ON DELETE CASCADE,
  scope_kind                TEXT    NOT NULL CHECK (scope_kind IN ('linear-team', 'jira-project')),
  scope_id                  TEXT    NOT NULL CHECK (length(scope_id) BETWEEN 1 AND 256),
  scope_name                TEXT    NOT NULL,
  transport                 TEXT    NOT NULL CHECK (transport IN ('api', 'mcp')),
  import_mode               TEXT    NOT NULL DEFAULT 'manual' CHECK (import_mode IN ('manual', 'auto')),
  filter                    TEXT    NOT NULL DEFAULT '',
  two_way                   INTEGER NOT NULL DEFAULT 0 CHECK (two_way IN (0, 1)),
  two_way_ack_at            INTEGER,
  push_agent_comments       INTEGER NOT NULL DEFAULT 0 CHECK (push_agent_comments IN (0, 1)),
  push_agent_text           INTEGER NOT NULL DEFAULT 0 CHECK (push_agent_text IN (0, 1)),
  assign_upstream           INTEGER NOT NULL DEFAULT 1 CHECK (assign_upstream IN (0, 1)),
  state_map                 TEXT    NOT NULL CHECK (json_valid(state_map)),
  assignee_map              TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(assignee_map)),
  default_assignee_agent_id TEXT    REFERENCES agents (id) ON DELETE SET NULL,
  state                     TEXT    NOT NULL DEFAULT 'active'
                              CHECK (state IN ('active', 'paused', 'disconnected')),
  paused_reason             TEXT    CHECK (paused_reason IS NULL OR paused_reason IN (
                              'user', 'account', 'scope_missing', 'schema', 'import')),
  last_synced_at            INTEGER,
  created_at                INTEGER NOT NULL,
  updated_at                INTEGER NOT NULL,
  UNIQUE (source, account_id, scope_id),
  CHECK ((source = 'linear') = (scope_kind = 'linear-team')),
  CHECK (two_way = 0 OR (transport = 'api' AND two_way_ack_at IS NOT NULL))
) STRICT;
CREATE INDEX task_source_links_account ON task_source_links (account_id);
CREATE INDEX task_source_links_assignee ON task_source_links (default_assignee_agent_id);
`,
};
