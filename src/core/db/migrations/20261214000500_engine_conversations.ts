import type { Migration } from './types';

/**
 * `conversations` (L06 §2.1), the only engine table M1 needs (sessions, runs, steps, messages and
 * the log arrive in M3). L06 §2.1 does not give `lead_agent_id` an `ON DELETE` rule; it is
 * `SET NULL` here, so an agent's delete cascade (L10 §5.4 step 17) never fails on a channel it led.
 * `rev` is the optimistic-concurrency revision every mutable entity carries (L02 §2.1).
 *
 * Omitted for later milestones (R98, L02 §5.4); each is added by its owner with
 * `ALTER TABLE conversations ADD COLUMN … REFERENCES … ON DELETE SET NULL` plus its index:
 * - `task_id` (FK `tasks.id`, L17) — M7.
 * - `automation_id` (FK `automations.id`, L18) — M7.
 * - `worktree_id` (FK `worktrees.id`, L20) — M6.
 * - `host_id` (FK `hosts.id`, L24b) — M10.
 * - `active_session_id` (FK `sessions.id`, L06 §2.2) — M3.
 * - `external_thread_key` (unique; external-instruction runs and bridges, L06 §5.3, §11) — M3.
 *   Not a foreign key, but nothing in M1 can set it, and a UNIQUE column cannot be added by
 *   `ALTER TABLE`: M3 adds the column and a unique index.
 */
export const engineConversations: Migration = {
  id: '20261214000500_engine_conversations',
  sql: `
CREATE TABLE conversations (
  id                     TEXT    NOT NULL PRIMARY KEY,
  kind                   TEXT    NOT NULL CHECK (kind IN ('dm', 'channel', 'session')),
  title                  TEXT    NOT NULL,
  title_source           TEXT    NOT NULL DEFAULT 'user'
                           CHECK (title_source IN ('user', 'auto', 'derived')),
  tag                    TEXT,
  lead_agent_id          TEXT    REFERENCES agents (id) ON DELETE SET NULL,
  origin                 TEXT    NOT NULL DEFAULT 'user' CHECK (origin IN (
                           'user', 'fork', 'worker', 'task', 'automation', 'routine', 'bridge',
                           'import')),
  parent_conversation_id TEXT    REFERENCES conversations (id) ON DELETE SET NULL,
  forked_from_message_id TEXT,
  hidden                 INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
  model_id               TEXT,
  provider_connection_id TEXT,
  effort                 TEXT,
  permission_mode        TEXT,
  auto_compact           TEXT    NOT NULL DEFAULT 'inherit' CHECK (
                           auto_compact IN ('inherit', 'auto', 'off')
                           OR (auto_compact GLOB '0.[0-9][0-9]'
                               AND CAST(auto_compact AS REAL) BETWEEN 0.5 AND 0.95)),
  status                 TEXT    NOT NULL DEFAULT 'active'
                           CHECK (status IN ('active', 'finished', 'archived')),
  archived_at            INTEGER,
  finished_at            INTEGER,
  pinned                 INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  muted                  INTEGER NOT NULL DEFAULT 0 CHECK (muted IN (0, 1)),
  queue_state            TEXT    NOT NULL DEFAULT 'open'
                           CHECK (queue_state IN ('open', 'paused_after_failure')),
  preview                TEXT    NOT NULL DEFAULT '',
  last_message_id        TEXT,
  last_message_at        INTEGER,
  last_read_ord          INTEGER NOT NULL DEFAULT 0,
  unread_count           INTEGER NOT NULL DEFAULT 0,
  rev                    INTEGER NOT NULL DEFAULT 1,
  created_at             INTEGER NOT NULL,
  updated_at             INTEGER NOT NULL,
  deleted_at             INTEGER
) STRICT;
CREATE INDEX conversations_lead_agent_id ON conversations (lead_agent_id);
CREATE INDEX conversations_parent_conversation_id ON conversations (parent_conversation_id);
CREATE INDEX conversations_list
  ON conversations (status, hidden, pinned DESC, last_message_at DESC);
`,
};
