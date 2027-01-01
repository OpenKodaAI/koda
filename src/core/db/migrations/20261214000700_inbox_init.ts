import type { Migration } from './types';

/**
 * `inbox_items` (L25 §2.2). M1 ships the table and its procedures with no producers (breakdown
 * §6 item 12).
 *
 * Omitted for later milestones (R98, L02 §5.4): none. Only `agent_id` is declared a foreign key
 * (`agents`, ON DELETE SET NULL); the other refs (`approval_id`, `conversation_id`,
 * `message_id`, `task_id`, `automation_id`, `run_id`, `needs_you_key`) are plain ids in L25 §2.2.
 * `notification_log` and `needs_you` (L25 §2.3, §2.4) arrive in M7.
 */
export const inboxInit: Migration = {
  id: '20261214000700_inbox_init',
  sql: `
CREATE TABLE inbox_items (
  id                 TEXT    NOT NULL PRIMARY KEY,
  kind               TEXT    NOT NULL,
  variant            TEXT,
  title_key          TEXT    NOT NULL,
  title_params       TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(title_params)),
  body_key           TEXT,
  body_params        TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(body_params)),
  body_text          TEXT,
  detail             TEXT,
  agent_id           TEXT    REFERENCES agents (id) ON DELETE SET NULL,
  href               TEXT    NOT NULL,
  source             TEXT,
  approval_id        TEXT,
  resolved_option_id TEXT,
  needs_you_key      TEXT,
  coalesce_key       TEXT,
  count              INTEGER NOT NULL DEFAULT 1,
  event_seq          INTEGER NOT NULL,
  conversation_id    TEXT,
  message_id         TEXT,
  task_id            TEXT,
  automation_id      TEXT,
  run_id             TEXT,
  at                 INTEGER NOT NULL,
  read_at            INTEGER,
  snoozed_until      INTEGER,
  created_at         INTEGER NOT NULL
) STRICT;
CREATE INDEX inbox_items_read_at_at ON inbox_items (read_at, at DESC);
CREATE INDEX inbox_items_kind_read_at ON inbox_items (kind, read_at);
CREATE UNIQUE INDEX inbox_items_coalesce_key ON inbox_items (coalesce_key)
  WHERE read_at IS NULL AND snoozed_until IS NULL;
CREATE INDEX inbox_items_approval_id ON inbox_items (approval_id);
CREATE INDEX inbox_items_needs_you_key ON inbox_items (needs_you_key);
`,
};
