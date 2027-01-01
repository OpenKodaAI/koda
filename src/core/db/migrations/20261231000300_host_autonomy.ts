import type { Migration } from './types';

/**
 * Automations installed on a host and what its vault holds (L24b §2.8, §4.8).
 *
 * The desktop owns what it wants (`desired`, `generation`); the host reports what it sees. `state`
 * is always computed from the other columns in the transaction that changes them. An automation has
 * at most one install that is not removed, so one side fires it.
 */
export const hostAutonomy: Migration = {
  id: '20261231000300_host_autonomy',
  sql: `
CREATE TABLE host_installs (
  install_id          TEXT    NOT NULL PRIMARY KEY,
  automation_id       TEXT    NOT NULL REFERENCES automations (id) ON DELETE RESTRICT,
  host_id             TEXT    NOT NULL REFERENCES hosts (id) ON DELETE RESTRICT,
  state               TEXT    NOT NULL DEFAULT 'installing' CHECK (state IN (
                        'installing', 'installed', 'uninstall_owed', 'desktop')),
  generation          INTEGER NOT NULL DEFAULT 1 CHECK (generation >= 1),
  generation_acked    INTEGER,
  desired             TEXT    NOT NULL DEFAULT 'installed'
                              CHECK (desired IN ('installed', 'paused', 'removed')),
  desired_reason      TEXT,
  rev_wanted          INTEGER NOT NULL,
  rev_installed       INTEGER,
  install_sent_at     INTEGER,
  uninstall_owed      INTEGER NOT NULL DEFAULT 0 CHECK (uninstall_owed IN (0, 1)),
  observed_json       TEXT    CHECK (observed_json IS NULL OR json_type(observed_json) = 'object'),
  resume_after        INTEGER NOT NULL,
  host_last_scheduled INTEGER,
  forced_at           INTEGER,
  intake_json         TEXT    CHECK (intake_json IS NULL OR json_type(intake_json) = 'object'),
  removed_at          INTEGER,
  updated_at          INTEGER NOT NULL,
  CHECK (generation_acked IS NULL OR generation_acked BETWEEN 1 AND generation),
  CHECK (CASE desired
    WHEN 'installed' THEN desired_reason IS NULL
    WHEN 'paused' THEN desired_reason IS NOT NULL AND desired_reason IN (
      'user', 'agent_paused', 'agent_archived', 'needs_confirmation', 'auto_pause', 'envelope')
    ELSE desired_reason IS NOT NULL AND desired_reason IN (
      'user', 'automation_deleted', 'agent_deleted', 'autonomy_off', 'host_archived', 'taken_over')
    END),
  CHECK (uninstall_owed = 0 OR (desired = 'removed' AND install_sent_at IS NOT NULL)),
  CHECK (forced_at IS NULL OR desired = 'removed'),
  CHECK (removed_at IS NULL OR (desired = 'removed' AND uninstall_owed = 0))
) STRICT;
CREATE UNIQUE INDEX host_installs_live ON host_installs (automation_id) WHERE desired <> 'removed';
CREATE INDEX host_installs_automation ON host_installs (automation_id);
CREATE INDEX host_installs_host ON host_installs (host_id);

CREATE TABLE host_vault_index (
  host_id    TEXT    NOT NULL REFERENCES hosts (id) ON DELETE CASCADE,
  ref        TEXT    NOT NULL,
  kind       TEXT    NOT NULL,
  scope_json TEXT    NOT NULL CHECK (json_type(scope_json) = 'array'),
  pushed_at  INTEGER,
  expires_at INTEGER,
  state      TEXT    NOT NULL CHECK (state IN ('present', 'put_owed', 'delete_owed')),
  grant_id   TEXT    REFERENCES integration_host_grants (id) ON DELETE SET NULL,
  PRIMARY KEY (host_id, ref),
  CHECK (state <> 'present' OR pushed_at IS NOT NULL)
) STRICT;
CREATE INDEX host_vault_index_owed ON host_vault_index (host_id, state) WHERE state <> 'present';
CREATE INDEX host_vault_index_grant ON host_vault_index (grant_id) WHERE grant_id IS NOT NULL;
`,
};
