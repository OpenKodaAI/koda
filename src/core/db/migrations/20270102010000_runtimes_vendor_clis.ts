import type { Migration } from './types';

/**
 * More vendor CLIs than four (L05 §2.1, ADR 0215). Which ones there are is a table in the contracts,
 * so the check on `runtime_installs.kind` holds the form of a name and no list.
 *
 * Several vendors speak ACP. The login that a CLI made by itself is therefore one for each installed
 * program, no longer one for each protocol: Grok Build and Kimi Code can both be signed in (R5912).
 */
export const runtimesVendorClis: Migration = {
  id: '20270102010000_runtimes_vendor_clis',
  sql: `
CREATE TABLE runtime_installs_new (
  host_id       TEXT    NOT NULL,
  kind          TEXT    NOT NULL CHECK (kind GLOB 'acp:acp_?*' OR (kind GLOB '[a-z]*' AND kind NOT GLOB '*[^a-z0-9-]*')),
  path          TEXT,
  path_source   TEXT    NOT NULL DEFAULT 'auto' CHECK (path_source IN ('auto','user')),
  version       TEXT,
  supported     INTEGER NOT NULL DEFAULT 0 CHECK (supported IN (0,1)),
  features_json TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(features_json) AND json_type(features_json)='object'),
  platform      TEXT    NOT NULL,
  detected_at   INTEGER NOT NULL,
  PRIMARY KEY (host_id, kind)
) STRICT;
INSERT INTO runtime_installs_new (host_id, kind, path, path_source, version, supported,
    features_json, platform, detected_at)
  SELECT host_id, kind, path, path_source, version, supported, features_json, platform, detected_at
  FROM runtime_installs;
DROP TABLE runtime_installs;
ALTER TABLE runtime_installs_new RENAME TO runtime_installs;

DROP INDEX provider_credentials_system_login;
CREATE UNIQUE INDEX provider_credentials_system_login
  ON provider_credentials (IFNULL(installation, runtime), IFNULL(host_id, ''))
  WHERE kind = 'cli' AND config_dir IS NULL;
`,
};
