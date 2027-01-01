import type { Migration } from './types';

/**
 * Vault and security tables (owner L03): `vault_keys` and `secrets` (columns in L02 §2.2),
 * `trusted_folders`, `media_allowlist` with its three default rows, and `secure_forms` (L03 §2).
 *
 * The row MAC arrives in M3 (R98 c): until then `trusted_folders.mac` defaults to `'unsigned'`,
 * and the M3 sealing step treats those rows as L03 §5.14 says.
 *
 * Omitted for later milestones (R98, L02 §5.4):
 * - `secure_forms.run_id` (FK `runs(id)` ON DELETE CASCADE, L06) — M3, with agent-origin forms.
 * - `guardrail_narrowings` (whole table, L03 §2) — M3, with the row MAC.
 */
export const secretsInit: Migration = {
  id: '20261214000200_secrets_init',
  sql: `
CREATE TABLE vault_keys (
  id                   TEXT    NOT NULL PRIMARY KEY,
  status               TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  wrap_method          TEXT    NOT NULL CHECK (wrap_method IN ('safe-storage', 'passphrase-scrypt')),
  wrapped_key          BLOB    NOT NULL,
  kdf_params           TEXT    CHECK (kdf_params IS NULL OR json_valid(kdf_params)),
  recovery_wrapped_key BLOB,
  recovery_kdf_params  TEXT    CHECK (recovery_kdf_params IS NULL OR json_valid(recovery_kdf_params)),
  check_value          BLOB    NOT NULL,
  created_at           INTEGER NOT NULL,
  retired_at           INTEGER
) STRICT;
CREATE UNIQUE INDEX vault_keys_one_active ON vault_keys (status) WHERE status = 'active';

CREATE TABLE secrets (
  id                 TEXT    NOT NULL PRIMARY KEY,
  kind               TEXT    NOT NULL CHECK (kind IN (
                       'api-key', 'oauth-token', 'oauth-refresh', 'password', 'login', 'ssh-key',
                       'ssh-passphrase', 'env', 'webhook-secret', 'link-token', 'token', 'generic')),
  label              TEXT    NOT NULL,
  owner_kind         TEXT    CHECK (owner_kind IS NULL OR owner_kind IN (
                       'provider', 'account', 'mcp', 'host', 'automation', 'agent', 'remote',
                       'workspace', 'computer')),
  owner_id           TEXT,
  hint               TEXT,
  allowed_origins    TEXT    CHECK (allowed_origins IS NULL OR json_valid(allowed_origins)),
  requested_by_agent TEXT,
  key_id             TEXT    NOT NULL REFERENCES vault_keys (id),
  nonce              BLOB    NOT NULL,
  ciphertext         BLOB    NOT NULL,
  revealable         INTEGER NOT NULL DEFAULT 0 CHECK (revealable IN (0, 1)),
  allow_on_hosts     INTEGER NOT NULL DEFAULT 0 CHECK (allow_on_hosts IN (0, 1)),
  status             TEXT    NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'unreadable', 'orphaned')),
  expires_at         INTEGER,
  last_used_at       INTEGER,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL,
  rev                INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX secrets_owner ON secrets (owner_kind, owner_id);

CREATE TABLE trusted_folders (
  path        TEXT    NOT NULL PRIMARY KEY,
  granted_at  INTEGER NOT NULL,
  granted_by  TEXT    NOT NULL,
  config_hash TEXT,
  revoked_at  INTEGER,
  mac         TEXT    NOT NULL DEFAULT 'unsigned'
) STRICT;

CREATE TABLE media_allowlist (
  host        TEXT    NOT NULL PRIMARY KEY,
  source      TEXT    NOT NULL CHECK (source IN ('default', 'user')),
  path_prefix TEXT    CHECK (path_prefix IS NULL OR source = 'default'),
  added_at    INTEGER NOT NULL
) STRICT;
INSERT INTO media_allowlist (host, source, path_prefix, added_at) VALUES
  ('avatars.githubusercontent.com', 'default', '/u/', 0),
  ('secure.gravatar.com', 'default', '/avatar/', 0),
  ('gitlab.com', 'default', '/uploads/-/system/user/avatar/', 0);

CREATE TABLE secure_forms (
  id              TEXT    NOT NULL PRIMARY KEY,
  origin          TEXT    NOT NULL CHECK (origin IN ('agent', 'ui')),
  agent_id        TEXT,
  conversation_id TEXT,
  target_origins  TEXT    CHECK (target_origins IS NULL OR json_valid(target_origins)),
  purpose_key     TEXT    NOT NULL,
  fields          TEXT    NOT NULL CHECK (json_valid(fields)),
  state           TEXT    NOT NULL DEFAULT 'pending'
                    CHECK (state IN ('pending', 'submitted', 'cancelled', 'expired')),
  result_refs     TEXT    CHECK (result_refs IS NULL OR json_valid(result_refs)),
  claimed_by      TEXT,
  expires_at      INTEGER NOT NULL,
  created_at      INTEGER NOT NULL,
  answered_at     INTEGER
) STRICT;
`,
};
