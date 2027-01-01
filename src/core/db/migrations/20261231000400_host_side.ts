import type { Migration } from './types';

/**
 * What a Core keeps when it serves as the host of a desktop (L24b §2.7). Both Cores run the same
 * migrations (R4479), so these tables stay empty on a desktop and an export leaves them out.
 *
 * Only `host_vault` ever holds a credential, encrypted under the key file of the host. The calls,
 * results and tombstones here are what makes a repeated message harmless, so none of them ends by
 * time while the desktop may still repeat it (R77).
 */
export const hostSide: Migration = {
  id: '20261231000400_host_side',
  sql: `
CREATE TABLE link_state (
  key   TEXT NOT NULL PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;

CREATE TABLE link_tombstones (
  run_id TEXT    NOT NULL PRIMARY KEY,
  at     INTEGER NOT NULL
) STRICT;
CREATE INDEX link_tombstones_at ON link_tombstones (at);

CREATE TABLE link_dedupe (
  kind        TEXT    NOT NULL,
  id          TEXT    NOT NULL,
  result_json TEXT    NOT NULL CHECK (json_valid(result_json)),
  at          INTEGER NOT NULL,
  PRIMARY KEY (kind, id)
) STRICT;
CREATE INDEX link_dedupe_at ON link_dedupe (at);

CREATE TABLE deferred_home_calls (
  call_id            TEXT    NOT NULL PRIMARY KEY,
  seq                INTEGER NOT NULL UNIQUE CHECK (seq > 0),
  root_run_id        TEXT    NOT NULL,
  run_id             TEXT    NOT NULL,
  service            TEXT    NOT NULL,
  input_json         TEXT    NOT NULL CHECK (json_valid(input_json)),
  recorded_at        INTEGER NOT NULL,
  taint_state        TEXT    NOT NULL,
  taint_sources_json TEXT    NOT NULL DEFAULT '[]' CHECK (json_type(taint_sources_json) = 'array'),
  instruction_source TEXT    NOT NULL,
  unattended         INTEGER NOT NULL CHECK (unattended IN (0, 1)),
  chain_depth        INTEGER NOT NULL CHECK (chain_depth >= 0),
  mode               TEXT    NOT NULL,
  result_json        TEXT    CHECK (result_json IS NULL OR json_valid(result_json)),
  state              TEXT    NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'stored')),
  CHECK ((state = 'stored') = (result_json IS NOT NULL))
) STRICT;
CREATE INDEX deferred_home_calls_pending ON deferred_home_calls (seq) WHERE state = 'pending';
CREATE INDEX deferred_home_calls_run ON deferred_home_calls (run_id);

CREATE TABLE worker_results (
  call_id       TEXT    NOT NULL PRIMARY KEY,
  worker_run_id TEXT    NOT NULL,
  result_json   TEXT    NOT NULL CHECK (json_valid(result_json)),
  at            INTEGER NOT NULL
) STRICT;

CREATE TABLE host_vault (
  ref        TEXT    NOT NULL PRIMARY KEY,
  kind       TEXT    NOT NULL,
  key_id     BLOB    NOT NULL CHECK (length(key_id) = 16),
  nonce      BLOB    NOT NULL CHECK (length(nonce) = 12),
  ciphertext BLOB    NOT NULL CHECK (length(ciphertext) >= 16),
  scope_json TEXT    NOT NULL CHECK (json_type(scope_json) = 'array'),
  expires_at INTEGER,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE autonomy_state (
  key   TEXT NOT NULL PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;

CREATE TABLE host_oauth_grants (
  ref               TEXT    NOT NULL PRIMARY KEY REFERENCES host_vault (ref) ON DELETE CASCADE,
  grant_id          TEXT    NOT NULL,
  token_url         TEXT    NOT NULL CHECK (token_url GLOB 'https://?*'),
  client_json       TEXT    NOT NULL CHECK (json_type(client_json) = 'object'),
  access_expires_at INTEGER
) STRICT;

CREATE TABLE link_installs (
  install_id      TEXT    NOT NULL PRIMARY KEY,
  automation_id   TEXT    NOT NULL,
  generation      INTEGER NOT NULL CHECK (generation >= 1),
  desired         TEXT    NOT NULL CHECK (desired IN ('installed', 'paused', 'removed')),
  desired_reason  TEXT,
  rev             INTEGER NOT NULL,
  template_sha256 TEXT    CHECK (template_sha256 IS NULL OR length(template_sha256) = 64),
  lease_until     INTEGER,
  resume_after    INTEGER NOT NULL,
  applied_at      INTEGER NOT NULL
) STRICT;
CREATE INDEX link_installs_automation ON link_installs (automation_id);

CREATE TABLE install_tombstones (
  install_id        TEXT    NOT NULL PRIMARY KEY,
  automation_id     TEXT    NOT NULL,
  generation        INTEGER NOT NULL,
  intake_json       TEXT    NOT NULL CHECK (json_type(intake_json) = 'object'),
  last_scheduled_at INTEGER,
  -- When the desktop left the id out of its list. The 90 days start then.
  dropped_at        INTEGER,
  at                INTEGER NOT NULL
) STRICT;
CREATE INDEX install_tombstones_dropped ON install_tombstones (dropped_at)
  WHERE dropped_at IS NOT NULL;
`,
};
