import type { Migration } from './types';

/**
 * What a two-way link still owes the tracker (L17 §2.2, §4.6): the outbox and the values that may
 * not leave Koda without the user. A field has at most one waiting row, plus the row behind a push
 * already in flight; comments have as many as were written.
 */
export const taskSync: Migration = {
  id: '20261225000300_task_sync',
  sql: `
CREATE TABLE task_sync_outbox (
  id             TEXT    NOT NULL PRIMARY KEY,
  task_id        TEXT    NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  link_id        TEXT    NOT NULL REFERENCES task_source_links (id) ON DELETE CASCADE,
  field          TEXT    NOT NULL CHECK (field IN (
                   'state', 'title', 'description', 'priority', 'due', 'labels', 'assignee', 'comment')),
  value          TEXT    NOT NULL CHECK (json_valid(value)),
  value_hash     TEXT    NOT NULL,
  base_hash      TEXT,
  author         TEXT    NOT NULL,
  tainted        INTEGER NOT NULL DEFAULT 0 CHECK (tainted IN (0, 1)),
  hold_reason    TEXT    CHECK (hold_reason IS NULL OR hold_reason IN (
                   'held_text', 'other_issue', 'agent_comment')),
  koda_at        INTEGER NOT NULL,
  marker         TEXT,
  remote_id      TEXT,
  state          TEXT    NOT NULL CHECK (state IN (
                   'awaiting-user', 'pending', 'sending', 'conflict', 'sent', 'dropped')),
  conflict_since INTEGER,
  attempts       INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error     TEXT,
  created_at     INTEGER NOT NULL,
  sent_at        INTEGER,
  CHECK (field != 'comment' OR state != 'conflict')
) STRICT;
CREATE INDEX task_sync_outbox_link ON task_sync_outbox (link_id, state, created_at);
CREATE INDEX task_sync_outbox_task ON task_sync_outbox (task_id, state);
CREATE UNIQUE INDEX task_sync_outbox_waiting ON task_sync_outbox (task_id, field)
  WHERE field != 'comment' AND state IN ('awaiting-user', 'pending', 'conflict');
CREATE UNIQUE INDEX task_sync_outbox_sending ON task_sync_outbox (task_id, field)
  WHERE field != 'comment' AND state = 'sending';
CREATE UNIQUE INDEX task_sync_outbox_marker ON task_sync_outbox (marker) WHERE marker IS NOT NULL;

CREATE TABLE task_field_holds (
  task_id    TEXT    NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  field      TEXT    NOT NULL,
  value_hash TEXT    NOT NULL,
  reason     TEXT    NOT NULL CHECK (reason IN ('held_text', 'other_issue', 'agent_comment')),
  sources    TEXT    NOT NULL DEFAULT '[]' CHECK (json_valid(sources)),
  since      INTEGER NOT NULL,
  PRIMARY KEY (task_id, field)
) STRICT;
`,
};
