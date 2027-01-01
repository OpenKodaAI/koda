import type { Migration } from './types';

/**
 * Kernel tables M1 adds (breakdown §2.4): `idempotency_keys` (owner L01, columns L02 §2.2),
 * `device_settings` (owner L26 §2.2) and the durable `jobs` queue (L02 §2.2), plus
 * `events.origin` (L02 §2.2), which `kernel_init` lacks. `kernel_init` has shipped to dev data
 * dirs, so the column is added with `ALTER TABLE` rather than by editing it.
 *
 * Omitted for later milestones (R98, L02 §5.4): none here. `settings.mac` (L26 §2.1) arrives with
 * the row MAC in M3.
 */
export const kernelM1: Migration = {
  id: '20261214000000_kernel_m1',
  sql: `
ALTER TABLE events ADD COLUMN origin TEXT;

CREATE TABLE idempotency_keys (
  key        TEXT    NOT NULL,
  principal  TEXT    NOT NULL,
  procedure  TEXT    NOT NULL,
  input_hash TEXT    NOT NULL,
  result     TEXT    NOT NULL CHECK (json_valid(result)),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (key, principal)
) STRICT;
CREATE INDEX idempotency_keys_created_at ON idempotency_keys (created_at);

CREATE TABLE device_settings (
  principal  TEXT    NOT NULL,
  key        TEXT    NOT NULL,
  value      TEXT    NOT NULL CHECK (json_valid(value)),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (principal, key)
) STRICT;

CREATE TABLE jobs (
  id           TEXT    NOT NULL PRIMARY KEY,
  kind         TEXT    NOT NULL,
  payload      TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(payload)),
  status       TEXT    NOT NULL DEFAULT 'queued'
                 CHECK (status IN ('queued', 'leased', 'done', 'failed', 'dead', 'cancelled')),
  priority     INTEGER NOT NULL DEFAULT 0,
  run_at       INTEGER NOT NULL,
  attempts     INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
  progress     TEXT    CHECK (progress IS NULL OR json_valid(progress)),
  dedup_key    TEXT,
  portable     INTEGER NOT NULL DEFAULT 0 CHECK (portable IN (0, 1)),
  last_error   TEXT    CHECK (last_error IS NULL OR json_valid(last_error)),
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  finished_at  INTEGER
) STRICT;
CREATE INDEX jobs_status_run_at_priority ON jobs (status, run_at, priority);
CREATE UNIQUE INDEX jobs_dedup_key ON jobs (dedup_key) WHERE status IN ('queued', 'leased');
`,
};
