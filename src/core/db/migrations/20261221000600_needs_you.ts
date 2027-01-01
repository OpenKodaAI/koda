import type { Migration } from './types';

/**
 * The needs-you projection (L25 §2.4; brought forward to M3 by Q5): one row per thing blocked on
 * the user, rebuilt by `needs-you.rebuild` when its consumer cursor is missing.
 *
 * A projection: no FKs (rows are rebuilt from runs, approvals and the L17/L24b sources, which
 * may not exist yet; `task_id` stays plain TEXT until `tasks`, M7).
 */
export const needsYou: Migration = {
  id: '20261221000600_needs_you',
  sql: `
CREATE TABLE needs_you (
  key             TEXT    NOT NULL PRIMARY KEY CHECK (
                    key GLOB 'run:*' OR key GLOB 'apr:*' OR key GLOB 'push:*' OR key GLOB 'home:*'),
  reason          TEXT    NOT NULL CHECK (reason IN (
                    'approval', 'input', 'expired', 'budget', 'credentials', 'runtime', 'storage',
                    'usage', 'unknown', 'interrupted', 'push', 'deferred')),
  run_id          TEXT,
  approval_id     TEXT,
  agent_id        TEXT,
  conversation_id TEXT,
  task_id         TEXT,
  inbox_item_id   TEXT,
  title_key       TEXT    NOT NULL,
  title_params    TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(title_params)),
  href            TEXT    NOT NULL,
  pending_since   INTEGER NOT NULL,
  expires_at      INTEGER
) STRICT;
CREATE INDEX needs_you_pending_since ON needs_you (pending_since);
CREATE INDEX needs_you_run ON needs_you (run_id);
`,
};
