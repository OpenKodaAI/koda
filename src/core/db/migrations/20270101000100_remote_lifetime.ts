import type { Migration } from './types';

/**
 * A device can stay paired until somebody removes it (L24 §2.2, ADR 0203). `expires_in_days` is NULL
 * then. `remote_pairings` is built again, because SQLite changes no CHECK in place. Nothing refers
 * to it, and what it holds ends after five minutes.
 */
export const remoteLifetime: Migration = {
  id: '20270101000100_remote_lifetime',
  sql: `
CREATE TABLE remote_pairings_new (
  id                 TEXT    NOT NULL PRIMARY KEY,
  token_hash         BLOB    NOT NULL UNIQUE CHECK (length(token_hash) = 32),
  scopes             TEXT    NOT NULL CHECK (json_type(scopes) = 'array'),
  expires_in_days    INTEGER CHECK (expires_in_days IS NULL OR expires_in_days BETWEEN 1 AND 365),
  state              TEXT    NOT NULL DEFAULT 'open' CHECK (state IN (
                       'open', 'claimed', 'approved', 'rejected', 'expired')),
  claimed_public_key BLOB    CHECK (claimed_public_key IS NULL OR length(claimed_public_key) = 32),
  claimed_name       TEXT    CHECK (claimed_name IS NULL OR length(claimed_name) BETWEEN 1 AND 60),
  claimed_platform   TEXT,
  sas                TEXT    CHECK (sas IS NULL OR sas GLOB '[0-9][0-9][0-9][0-9][0-9][0-9]'),
  webauthn_json      TEXT    CHECK (webauthn_json IS NULL OR json_valid(webauthn_json)),
  device_id          TEXT    REFERENCES remote_devices (id) ON DELETE SET NULL,
  host_id            TEXT,
  created_at         INTEGER NOT NULL,
  expires_at         INTEGER NOT NULL,
  CHECK (state NOT IN ('claimed', 'approved') OR claimed_public_key IS NOT NULL),
  CHECK (state <> 'claimed' OR sas IS NOT NULL),
  CHECK (state = 'approved' OR device_id IS NULL)
) STRICT;
INSERT INTO remote_pairings_new (id, token_hash, scopes, expires_in_days, state,
  claimed_public_key, claimed_name, claimed_platform, sas, webauthn_json, device_id, host_id,
  created_at, expires_at)
SELECT id, token_hash, scopes, expires_in_days, state,
  claimed_public_key, claimed_name, claimed_platform, sas, webauthn_json, device_id, host_id,
  created_at, expires_at
FROM remote_pairings;
DROP TABLE remote_pairings;
ALTER TABLE remote_pairings_new RENAME TO remote_pairings;
CREATE INDEX remote_pairings_created ON remote_pairings (created_at);
-- One pairing waits at a time (L24 §4.2).
CREATE UNIQUE INDEX remote_pairings_live ON remote_pairings ((1))
  WHERE state IN ('open', 'claimed');
`,
};
