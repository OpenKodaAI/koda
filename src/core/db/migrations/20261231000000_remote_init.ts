import type { Migration } from './types';

/**
 * Paired devices, pairings, push subscriptions and blocks (L24 §2.1 to §2.4).
 *
 * A device has no token: its static key, proven in the handshake of each connection, is the
 * credential, so revoking or expiring acts on the row. What a connection may do now (the time until
 * which it is verified, the grants for terminal input) lives in memory and ends with the Core.
 */
export const remoteInit: Migration = {
  id: '20261231000000_remote_init',
  sql: `
CREATE TABLE remote_devices (
  id                    TEXT    NOT NULL PRIMARY KEY,
  name                  TEXT    NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  platform              TEXT    NOT NULL CHECK (platform IN (
                          'ios', 'android', 'macos', 'windows', 'linux', 'other')),
  public_key            BLOB    NOT NULL UNIQUE CHECK (length(public_key) = 32),
  origin                TEXT    NOT NULL,
  scopes                TEXT    NOT NULL CHECK (json_type(scopes) = 'array'),
  state                 TEXT    NOT NULL DEFAULT 'active'
                                CHECK (state IN ('active', 'expired', 'revoked')),
  notifications         INTEGER NOT NULL DEFAULT 1 CHECK (notifications IN (0, 1)),
  confirm_on_device     INTEGER NOT NULL DEFAULT 0 CHECK (confirm_on_device IN (0, 1)),
  webauthn_cred_id      BLOB    CHECK (webauthn_cred_id IS NULL OR
                                  length(webauthn_cred_id) BETWEEN 1 AND 1023),
  webauthn_public_key   BLOB,
  webauthn_sign_count   INTEGER NOT NULL DEFAULT 0 CHECK (webauthn_sign_count >= 0),
  webauthn_window_until INTEGER,
  -- The autonomous host whose own room the device joined (R4482). NULL for this computer.
  host_id               TEXT,
  paired_at             INTEGER NOT NULL,
  expires_at            INTEGER NOT NULL,
  last_seen_at          INTEGER,
  last_source           TEXT,
  revoked_at            INTEGER,
  CHECK ((webauthn_cred_id IS NULL) = (webauthn_public_key IS NULL)),
  CHECK (confirm_on_device = 0 OR webauthn_cred_id IS NOT NULL),
  CHECK ((state = 'revoked') = (revoked_at IS NOT NULL))
) STRICT;
CREATE INDEX remote_devices_expiry ON remote_devices (expires_at) WHERE state = 'active';

CREATE TABLE remote_pairings (
  id                 TEXT    NOT NULL PRIMARY KEY,
  token_hash         BLOB    NOT NULL UNIQUE CHECK (length(token_hash) = 32),
  scopes             TEXT    NOT NULL CHECK (json_type(scopes) = 'array'),
  expires_in_days    INTEGER NOT NULL DEFAULT 30 CHECK (expires_in_days BETWEEN 1 AND 365),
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
CREATE INDEX remote_pairings_created ON remote_pairings (created_at);
-- One pairing waits at a time (L24 §4.2).
CREATE UNIQUE INDEX remote_pairings_live ON remote_pairings ((1))
  WHERE state IN ('open', 'claimed');

CREATE TABLE remote_push_subscriptions (
  device_id  TEXT    NOT NULL PRIMARY KEY REFERENCES remote_devices (id) ON DELETE CASCADE,
  endpoint   TEXT    NOT NULL CHECK (endpoint GLOB 'https://?*'),
  p256dh     BLOB    NOT NULL CHECK (length(p256dh) = 65),
  auth       BLOB    NOT NULL CHECK (length(auth) = 16),
  created_at INTEGER NOT NULL,
  last_ok_at INTEGER,
  fail_count INTEGER NOT NULL DEFAULT 0 CHECK (fail_count >= 0)
) STRICT;

CREATE TABLE remote_blocks (
  subject TEXT    NOT NULL PRIMARY KEY CHECK (subject = 'pairing' OR subject GLOB 'src:?*'),
  until   INTEGER NOT NULL,
  reason  TEXT    NOT NULL CHECK (reason IN ('handshake_failures', 'pairing_failures'))
) STRICT;
`,
};
