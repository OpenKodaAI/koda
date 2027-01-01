import type { Migration } from './types';

export const runtimesInit: Migration = {
  id: '20261224000000_runtimes_init',
  sql: `
CREATE UNIQUE INDEX provider_credentials_system_login ON provider_credentials (runtime)
  WHERE kind = 'cli' AND config_dir IS NULL;

CREATE TABLE runtime_installs (
  host_id       TEXT    NOT NULL,
  kind          TEXT    NOT NULL CHECK (kind IN ('claude-cli','codex','copilot','grok') OR kind GLOB 'acp:acp_?*'),
  path          TEXT,
  path_source   TEXT    NOT NULL DEFAULT 'auto' CHECK (path_source IN ('auto','user')),
  version       TEXT,
  supported     INTEGER NOT NULL DEFAULT 0 CHECK (supported IN (0,1)),
  features_json TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(features_json) AND json_type(features_json)='object'),
  platform      TEXT    NOT NULL,
  detected_at   INTEGER NOT NULL,
  PRIMARY KEY (host_id, kind)
) STRICT;

CREATE TABLE acp_agents (
  id            TEXT    NOT NULL PRIMARY KEY,
  connection_id TEXT    NOT NULL REFERENCES provider_connections (id) ON DELETE CASCADE,
  registry_id   TEXT,
  name          TEXT    NOT NULL,
  command       TEXT    NOT NULL,
  args_json     TEXT    NOT NULL DEFAULT '[]' CHECK (json_valid(args_json) AND json_type(args_json)='array'),
  env_json      TEXT    NOT NULL DEFAULT '[]' CHECK (json_valid(env_json) AND json_type(env_json)='array'),
  trusted_at    INTEGER,
  created_at    INTEGER NOT NULL
) STRICT;
CREATE INDEX acp_agents_connection ON acp_agents (connection_id);

CREATE TABLE runtime_disclosures (
  runtime            TEXT    NOT NULL CHECK (runtime IN ('claude-cli','codex','copilot','acp')),
  disclosure_version INTEGER NOT NULL CHECK (disclosure_version > 0),
  accepted_at        INTEGER NOT NULL,
  PRIMARY KEY (runtime, disclosure_version)
) STRICT;

CREATE TABLE runtime_full_access_acks (
  id          TEXT    NOT NULL PRIMARY KEY,
  runtime     TEXT    NOT NULL CHECK (runtime IN ('claude-cli','codex','copilot','acp')),
  target_key  TEXT    NOT NULL CHECK (target_key='local' OR target_key GLOB 'hst_?*'),
  rows_json   TEXT    NOT NULL CHECK (json_valid(rows_json) AND json_type(rows_json)='array'),
  ack_version INTEGER NOT NULL CHECK (ack_version > 0),
  accepted_at INTEGER NOT NULL,
  accepted_by TEXT    NOT NULL CHECK (accepted_by='local-desktop'),
  revoked_at  INTEGER,
  mac         TEXT    NOT NULL DEFAULT 'unsigned'
) STRICT;
CREATE INDEX runtime_acks_target ON runtime_full_access_acks (runtime, target_key, revoked_at);

CREATE TABLE runtime_sessions (
  session_id         TEXT    NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  agent_id           TEXT    NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  runtime            TEXT    NOT NULL CHECK (runtime IN ('native','claude-cli','codex','copilot','acp')),
  credential_id      TEXT    REFERENCES provider_credentials (id) ON DELETE SET NULL,
  external_id        TEXT,
  state              TEXT    NOT NULL DEFAULT 'idle' CHECK (state IN ('idle','live','lost')),
  cwd                TEXT    NOT NULL,
  model_slug         TEXT,
  permission_mode    TEXT    NOT NULL CHECK (permission_mode IN ('ask','auto-edit','full-access','plan')),
  native_mode        TEXT,
  mediation          TEXT    NOT NULL DEFAULT 'none'
                       CHECK (mediation IN ('native','http-hook','helper','handler','acp','none')),
  guarantee_level    TEXT    NOT NULL CHECK (guarantee_level IN ('full','partial','minimal')),
  host_id            TEXT,
  drive              TEXT    NOT NULL DEFAULT 'local' CHECK (drive IN ('local','ssh-channel')),
  unenforced_json    TEXT    NOT NULL DEFAULT '[]' CHECK (json_valid(unenforced_json) AND json_type(unenforced_json)='array'),
  full_access_ack_id TEXT    REFERENCES runtime_full_access_acks (id) ON DELETE SET NULL,
  resumable          INTEGER NOT NULL DEFAULT 0 CHECK (resumable IN (0,1)),
  last_seen_seq      INTEGER NOT NULL DEFAULT 0 CHECK (last_seen_seq >= 0),
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL,
  PRIMARY KEY (session_id, agent_id)
) STRICT;
CREATE INDEX runtime_sessions_agent ON runtime_sessions (agent_id);
CREATE INDEX runtime_sessions_credential ON runtime_sessions (credential_id);
CREATE INDEX runtime_sessions_ack ON runtime_sessions (full_access_ack_id);

-- Credential identity is pinned for a session. A replacement login cannot claim its thread.
CREATE TRIGGER runtime_session_credential_loss
AFTER UPDATE OF credential_id ON runtime_sessions
WHEN OLD.credential_id IS NOT NULL AND NEW.credential_id IS NULL
BEGIN
  UPDATE runtime_sessions SET state='lost', external_id=NULL, resumable=0, full_access_ack_id=NULL
   WHERE session_id=NEW.session_id AND agent_id=NEW.agent_id;
END;
`,
};
