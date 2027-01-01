import type { Migration } from './types';

/**
 * Provider tables (L04 §2.1–§2.8): `provider_connections`, `provider_credentials`, `models`
 * (projection), `catalogue_snapshots`, `model_overrides`, `price_rules`, `plan_periods`,
 * `usage_windows` and `usage_window_history`. CHECK lists are written out, not interpolated, so a
 * change to a shared constant never changes this checksum (a test keeps them equal to the
 * contract's enums).
 *
 * `provider_connections.default_credential_id` and `provider_credentials.connection_id` reference
 * each other; SQLite accepts it because both tables exist before any row is written.
 *
 * Omitted for later milestones (R98 b, L02 §5.4):
 * - `provider_credentials.host_id` (FK `hosts`, M10) and the one-system-login-per-runtime index,
 *   which needs it; M6 adds `UNIQUE(runtime) WHERE kind = 'cli' AND config_dir IS NULL`, M10
 *   rebuilds it with `IFNULL(host_id, '')` (R102).
 * `brand` has no CHECK: the test build adds `fake` (L28), validated by the Core's Zod schema.
 * Brand rows are seeded by code at boot (breakdown §2.4), not here: their ids come from
 * `kernel/ids`.
 */
export const providersInit: Migration = {
  id: '20261218000000_providers_init',
  sql: `
CREATE TABLE provider_connections (
  id                    TEXT    NOT NULL PRIMARY KEY,
  brand                 TEXT    NOT NULL,
  name                  TEXT    NOT NULL,
  base_url              TEXT,
  catalogue_provider    TEXT,
  default_credential_id TEXT    REFERENCES provider_credentials (id) ON DELETE SET NULL,
  enabled               INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  removable             INTEGER NOT NULL DEFAULT 1 CHECK (removable IN (0, 1)),
  models_synced_at      INTEGER,
  max_in_flight         INTEGER NOT NULL DEFAULT 4 CHECK (max_in_flight BETWEEN 1 AND 32),
  max_concurrent_runs   INTEGER CHECK (max_concurrent_runs IS NULL OR max_concurrent_runs BETWEEN 1 AND 16),
  created_at            INTEGER NOT NULL,
  updated_at            INTEGER NOT NULL
) STRICT;

CREATE UNIQUE INDEX provider_connections_name ON provider_connections (lower(name));

CREATE TABLE provider_credentials (
  id                 TEXT    NOT NULL PRIMARY KEY,
  connection_id      TEXT    NOT NULL REFERENCES provider_connections (id) ON DELETE CASCADE,
  kind               TEXT    NOT NULL CHECK (kind IN ('api-key', 'cli', 'local', 'none')),
  label              TEXT    NOT NULL,
  secret_id          TEXT,
  masked             TEXT,
  runtime            TEXT    CHECK (runtime IS NULL OR runtime IN ('claude-cli', 'codex', 'copilot', 'acp')),
  config_dir         TEXT,
  status             TEXT    NOT NULL DEFAULT 'untested'
                       CHECK (status IN ('untested', 'ok', 'error', 'signed-out')),
  last_error         TEXT,
  last_tested_at     INTEGER,
  latency_ms         INTEGER,
  plan_key           TEXT,
  plan_name          TEXT,
  plan_name_source   TEXT    CHECK (plan_name_source IS NULL OR plan_name_source IN ('runtime', 'user')),
  plan_monthly_micro INTEGER CHECK (plan_monthly_micro IS NULL OR plan_monthly_micro BETWEEN 0 AND 10000000000),
  rotate_on_limit    INTEGER NOT NULL DEFAULT 0 CHECK (rotate_on_limit IN (0, 1)),
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL
) STRICT;

CREATE INDEX provider_credentials_connection ON provider_credentials (connection_id);
CREATE UNIQUE INDEX provider_credentials_label ON provider_credentials (connection_id, lower(label));

CREATE TABLE models (
  id             TEXT    NOT NULL PRIMARY KEY,
  connection_id  TEXT    NOT NULL REFERENCES provider_connections (id) ON DELETE CASCADE,
  slug           TEXT    NOT NULL,
  catalogue_key  TEXT,
  profile_json   TEXT    NOT NULL CHECK (json_valid(profile_json)),
  profile_source TEXT    NOT NULL
                   CHECK (profile_source IN ('catalogue', 'runtime', 'local-server', 'inferred', 'override')),
  enabled        INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  available      INTEGER NOT NULL DEFAULT 1 CHECK (available IN (0, 1)),
  price_rule_id  TEXT,
  synced_at      INTEGER NOT NULL
) STRICT;

CREATE INDEX models_connection_enabled ON models (connection_id, enabled);
CREATE INDEX models_catalogue_key ON models (catalogue_key);

CREATE TABLE catalogue_snapshots (
  id         INTEGER NOT NULL PRIMARY KEY,
  source     TEXT    NOT NULL CHECK (source IN ('bundled', 'remote')),
  etag       TEXT,
  fetched_at INTEGER NOT NULL,
  sha256     TEXT    NOT NULL,
  body       BLOB    NOT NULL,
  active     INTEGER NOT NULL DEFAULT 0 CHECK (active IN (0, 1))
) STRICT;

CREATE TABLE model_overrides (
  catalogue_key TEXT    NOT NULL PRIMARY KEY,
  patch_json    TEXT    NOT NULL CHECK (json_valid(patch_json)),
  updated_at    INTEGER NOT NULL
) STRICT;

CREATE TABLE price_rules (
  id             TEXT    NOT NULL PRIMARY KEY,
  catalogue_key  TEXT    NOT NULL,
  version        INTEGER NOT NULL CHECK (version >= 1),
  effective_from INTEGER NOT NULL CHECK (effective_from >= 0),
  source         TEXT    NOT NULL CHECK (source IN ('models.dev', 'koda', 'user')),
  rule_json      TEXT    NOT NULL CHECK (json_valid(rule_json)),
  created_at     INTEGER NOT NULL
) STRICT;

CREATE INDEX price_rules_key_effective ON price_rules (catalogue_key, effective_from);
CREATE UNIQUE INDEX price_rules_key_version ON price_rules (catalogue_key, version);

CREATE TABLE plan_periods (
  id            INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  credential_id TEXT    NOT NULL,
  connection_id TEXT    NOT NULL,
  plan_name     TEXT,
  monthly_micro INTEGER CHECK (monthly_micro IS NULL OR monthly_micro BETWEEN 0 AND 10000000000),
  valid_from    INTEGER NOT NULL,
  valid_to      INTEGER CHECK (valid_to IS NULL OR valid_to >= valid_from)
) STRICT;

CREATE INDEX plan_periods_connection_from ON plan_periods (connection_id, valid_from);

CREATE TABLE usage_windows (
  credential_id TEXT    NOT NULL REFERENCES provider_credentials (id) ON DELETE CASCADE,
  window_key    TEXT    NOT NULL,
  label         TEXT    NOT NULL,
  used          REAL    CHECK (used IS NULL OR used BETWEEN 0.0 AND 1.0),
  peak_used     REAL    CHECK (peak_used IS NULL OR peak_used BETWEEN 0.0 AND 1.0),
  resets_at     INTEGER,
  source        TEXT    NOT NULL CHECK (source IN ('cli-event', 'cli-request', 'provider-api', 'none')),
  observed_at   INTEGER,
  PRIMARY KEY (credential_id, window_key)
) STRICT;

CREATE TABLE usage_window_history (
  credential_id TEXT    NOT NULL,
  window_key    TEXT    NOT NULL,
  window_end    INTEGER NOT NULL,
  peak_used     REAL    NOT NULL CHECK (peak_used BETWEEN 0.0 AND 1.0),
  PRIMARY KEY (credential_id, window_key, window_end)
) STRICT;
`,
};
