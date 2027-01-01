import type { Migration } from './types';

/**
 * Hosts and their open forwards (L24b §2.1, §2.2).
 *
 * The Core creates the row of this computer (`hst_local`) when it starts, because a migration makes
 * no random namespace. `host_id` in older tables stays plain text (R4477), and so does the one that
 * conversations get here (L06 §2.1): the target of a session, NULL for this computer. The state of a
 * link is in
 * memory; only what must survive a restart (`link_block`) is a column.
 */
export const hostsInit: Migration = {
  id: '20261231000100_hosts_init',
  sql: `
CREATE TABLE hosts (
  id                        TEXT    NOT NULL PRIMARY KEY,
  name                      TEXT    NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 40),
  kind                      TEXT    NOT NULL CHECK (kind IN ('local', 'ssh')),
  hidden                    INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
  address                   TEXT,
  port                      INTEGER NOT NULL DEFAULT 22 CHECK (port BETWEEN 1 AND 65535),
  username                  TEXT,
  auth                      TEXT    NOT NULL DEFAULT 'agent'
                                    CHECK (auth IN ('agent', 'key', 'password')),
  key_path                  TEXT,
  key_passphrase_secret     TEXT    REFERENCES secrets (id) ON DELETE SET NULL,
  password_secret           TEXT    REFERENCES secrets (id) ON DELETE SET NULL,
  jump_host_id              TEXT    REFERENCES hosts (id) ON DELETE RESTRICT,
  transport                 TEXT    NOT NULL DEFAULT 'ssh2'
                                    CHECK (transport IN ('ssh2', 'system-ssh')),
  ssh_config_alias          TEXT,
  proxy_command_sha256      TEXT    CHECK (proxy_command_sha256 IS NULL OR
                                      length(proxy_command_sha256) = 64),
  default_dir               TEXT,
  concurrency               INTEGER NOT NULL DEFAULT 2 CHECK (concurrency BETWEEN 1 AND 16),
  env                       TEXT    NOT NULL DEFAULT '[]' CHECK (json_type(env) = 'array'),
  mode                      TEXT    NOT NULL DEFAULT 'agentless'
                                    CHECK (mode IN ('agentless', 'remote-core')),
  namespace                 TEXT    NOT NULL UNIQUE CHECK (
                              length(namespace) = 26 AND namespace NOT GLOB '*[^0-9A-Za-z]*'),
  host_key_alg              TEXT,
  host_key_sha256           TEXT    CHECK (host_key_sha256 IS NULL OR
                                      host_key_sha256 GLOB 'SHA256:?*'),
  host_key_confirmed_at     INTEGER,
  link_block                TEXT    CHECK (link_block IS NULL OR
                                      link_block IN ('auth_failed', 'key_mismatch', 'needs_user')),
  core_state                TEXT    NOT NULL DEFAULT 'none' CHECK (core_state IN (
                              'none', 'installing', 'install_failed', 'installed', 'update_pending',
                              'incompatible', 'newer_on_host')),
  core_version              TEXT,
  core_link_token_secret    TEXT    REFERENCES secrets (id) ON DELETE SET NULL,
  agent_forwarding          INTEGER NOT NULL DEFAULT 0 CHECK (agent_forwarding IN (0, 1)),
  keep_connected            INTEGER NOT NULL DEFAULT 0 CHECK (keep_connected IN (0, 1)),
  capabilities              TEXT    CHECK (capabilities IS NULL OR
                                      json_type(capabilities) = 'object'),
  probed_at                 INTEGER,
  last_seen_at              INTEGER,
  last_error                TEXT,
  cleanup_pending           INTEGER NOT NULL DEFAULT 0 CHECK (cleanup_pending IN (0, 1)),
  abandoned_at              INTEGER,
  platform                  TEXT    CHECK (platform IS NULL OR platform IN ('posix', 'windows')),
  autonomy                  TEXT    NOT NULL DEFAULT 'off' CHECK (autonomy IN ('off', 'on')),
  autonomy_ack_version      INTEGER,
  autonomy_acked_at         INTEGER,
  -- A paired device may answer the host through a room of its own (R4482).
  autonomy_device_path      INTEGER NOT NULL DEFAULT 0 CHECK (autonomy_device_path IN (0, 1)),
  boot_service              TEXT    NOT NULL DEFAULT 'none'
                                    CHECK (boot_service IN ('none', 'requested', 'installed', 'failed')),
  autonomy_webhook_base     TEXT    CHECK (autonomy_webhook_base IS NULL OR
                                      autonomy_webhook_base GLOB 'https://?*'),
  autonomy_max_offline_days INTEGER DEFAULT 30 CHECK (autonomy_max_offline_days IS NULL OR
                                      autonomy_max_offline_days BETWEEN 1 AND 365),
  autonomy_orphan_days      INTEGER DEFAULT 30 CHECK (autonomy_orphan_days IS NULL OR
                                      autonomy_orphan_days BETWEEN 1 AND 3650),
  autonomy_envelope_pct     INTEGER NOT NULL DEFAULT 20
                                    CHECK (autonomy_envelope_pct BETWEEN 1 AND 100),
  managed_runtimes          TEXT    NOT NULL DEFAULT '{}'
                                    CHECK (json_type(managed_runtimes) = 'object'),
  archived_at               INTEGER,
  created_at                INTEGER NOT NULL,
  updated_at                INTEGER NOT NULL,
  CHECK ((kind = 'local') = (id = 'hst_local')),
  CHECK (kind = 'local' OR address IS NOT NULL OR ssh_config_alias IS NOT NULL),
  CHECK (kind = 'ssh' OR (mode = 'agentless' AND archived_at IS NULL AND hidden = 0)),
  CHECK (jump_host_id IS NULL OR jump_host_id <> id),
  CHECK (autonomy = 'off' OR (mode = 'remote-core' AND autonomy_ack_version IS NOT NULL)),
  CHECK (autonomy_device_path = 0 OR autonomy = 'on'),
  CHECK (host_key_confirmed_at IS NULL OR host_key_sha256 IS NOT NULL)
) STRICT;
CREATE INDEX hosts_archived ON hosts (archived_at);
CREATE INDEX hosts_jump ON hosts (jump_host_id) WHERE jump_host_id IS NOT NULL;

CREATE TABLE host_forwards (
  id          TEXT    NOT NULL PRIMARY KEY,
  host_id     TEXT    NOT NULL REFERENCES hosts (id) ON DELETE CASCADE,
  remote_host TEXT    NOT NULL DEFAULT '127.0.0.1',
  remote_port INTEGER NOT NULL CHECK (remote_port BETWEEN 1 AND 65535),
  local_port  INTEGER NOT NULL CHECK (local_port BETWEEN 1 AND 65535),
  label       TEXT,
  state       TEXT    NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'closed', 'error')),
  created_by  TEXT    NOT NULL,
  created_at  INTEGER NOT NULL
) STRICT;
CREATE INDEX host_forwards_host ON host_forwards (host_id);
CREATE UNIQUE INDEX host_forwards_open ON host_forwards (host_id, remote_host, remote_port)
  WHERE state = 'open';

ALTER TABLE conversations ADD COLUMN host_id TEXT;
`,
};
