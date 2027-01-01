import type { Migration } from './types';

/**
 * Kernel tables M0 needs (L02 §2.2): `kernel_meta`, `settings`, `change_feed` (owner L01) and
 * `events`. `schema_migrations` is created by the runner itself. The remaining kernel tables
 * (`device_settings`, `idempotency_keys`, `jobs`, `blobs`, `blob_refs`, `secrets`,
 * `vault_keys`) arrive with the milestones that use them.
 */
export const kernelInit: Migration = {
  id: '20261211000000_kernel_init',
  sql: `
CREATE TABLE kernel_meta (
  key        TEXT    NOT NULL PRIMARY KEY,
  value      TEXT    NOT NULL CHECK (json_valid(value)),
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE settings (
  key        TEXT    NOT NULL PRIMARY KEY,
  value      TEXT    NOT NULL CHECK (json_valid(value)),
  updated_at INTEGER NOT NULL,
  updated_by TEXT    NOT NULL
) STRICT;

CREATE TABLE change_feed (
  change_seq INTEGER PRIMARY KEY AUTOINCREMENT,
  topic      TEXT    NOT NULL,
  entity_id  TEXT,
  op         TEXT    NOT NULL CHECK (op IN ('upsert', 'delete', 'invalidate')),
  at         INTEGER NOT NULL
) STRICT;
CREATE INDEX change_feed_at ON change_feed (at);

CREATE TABLE events (
  seq             INTEGER PRIMARY KEY AUTOINCREMENT,
  id              TEXT    NOT NULL UNIQUE,
  name            TEXT    NOT NULL,
  v               INTEGER NOT NULL DEFAULT 1,
  at              INTEGER NOT NULL,
  principal       TEXT    NOT NULL,
  agent_id        TEXT,
  conversation_id TEXT,
  task_id         TEXT,
  automation_id   TEXT,
  run_id          TEXT,
  entity_kind     TEXT,
  entity_id       TEXT,
  causation_id    TEXT,
  chain_depth     INTEGER NOT NULL DEFAULT 0,
  audit           INTEGER NOT NULL DEFAULT 0 CHECK (audit IN (0, 1)),
  payload         TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(payload) AND length(payload) <= 16384)
) STRICT;
CREATE INDEX events_name_seq ON events (name, seq);
CREATE INDEX events_agent_seq ON events (agent_id, seq);
CREATE INDEX events_task_seq ON events (task_id, seq);
CREATE INDEX events_entity_seq ON events (entity_kind, entity_id, seq);
CREATE INDEX events_at ON events (at);
CREATE INDEX events_audit_at ON events (audit, at) WHERE audit = 1;
`,
};
