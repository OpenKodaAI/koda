import type { Migration } from './types';

/**
 * What the desktop and the host keep about an installed automation (L24b §2.7, §2.8, §4.8).
 *
 * `host_installs` is built again. A record outlives its automation while the host has not confirmed
 * the removal, so it holds the name itself and does not refer to the row (R5120). `facts_json` is
 * what this desktop reads of the content that it made last: the credentials it names, and what its
 * runs may ask for and cost. The reasons are the ones of L18, which decides them. No row can have
 * been written before this version.
 *
 * On the host, `link_templates` is what the desktop sent and the next reconcile puts to work, and
 * `link_automation_runs` numbers the runs in the order in which they are told, because a clock can
 * go back.
 *
 * The separate API credential of an account goes to a host with a record of its own, beside the one
 * of the sign-in (L16 §5.11, R5132): the two end at different places.
 */
export const installsOnHosts: Migration = {
  id: '20261231000600_installs_on_hosts',
  sql: `
CREATE TABLE host_installs_new (
  install_id          TEXT    NOT NULL PRIMARY KEY,
  automation_id       TEXT    NOT NULL,
  name                TEXT    NOT NULL DEFAULT '',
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
  template_sha256     TEXT    CHECK (template_sha256 IS NULL OR length(template_sha256) = 64),
  facts_json          TEXT    CHECK (facts_json IS NULL OR json_type(facts_json) = 'object'),
  install_sent_at     INTEGER,
  owed_at             INTEGER,
  uninstall_owed      INTEGER NOT NULL DEFAULT 0 CHECK (uninstall_owed IN (0, 1)),
  observed_json       TEXT    CHECK (observed_json IS NULL OR json_type(observed_json) = 'object'),
  last_error          TEXT,
  webhook_path        TEXT,
  resume_after        INTEGER,
  host_last_scheduled INTEGER,
  forced_at           INTEGER,
  intake_json         TEXT    CHECK (intake_json IS NULL OR json_type(intake_json) = 'object'),
  removed_at          INTEGER,
  told_at             INTEGER,
  updated_at          INTEGER NOT NULL,
  CHECK (generation_acked IS NULL OR generation_acked BETWEEN 1 AND generation),
  CHECK (CASE desired
    WHEN 'installed' THEN desired_reason IS NULL
    WHEN 'paused' THEN desired_reason IS NOT NULL AND desired_reason IN (
      'user', 'agent_paused', 'agent_archived', 'agent_missing', 'needs_confirmation',
      'auto_pause', 'integration', 'secret', 'import', 'envelope')
    ELSE desired_reason IS NOT NULL AND desired_reason IN (
      'user', 'automation_deleted', 'agent_deleted', 'autonomy_off', 'host_archived', 'taken_over')
    END),
  CHECK (uninstall_owed = 0 OR (desired = 'removed' AND install_sent_at IS NOT NULL)),
  CHECK (forced_at IS NULL OR desired = 'removed'),
  CHECK (removed_at IS NULL OR (desired = 'removed' AND uninstall_owed = 0))
) STRICT;
INSERT INTO host_installs_new (install_id, automation_id, host_id, state, generation,
    generation_acked, desired, desired_reason, rev_wanted, rev_installed, install_sent_at,
    uninstall_owed, observed_json, resume_after, host_last_scheduled, forced_at, intake_json,
    removed_at, updated_at)
  SELECT install_id, automation_id, host_id, state, generation, generation_acked, desired,
    desired_reason, rev_wanted, rev_installed, install_sent_at, uninstall_owed, observed_json,
    resume_after, host_last_scheduled, forced_at, intake_json, removed_at, updated_at
  FROM host_installs;
DROP TABLE host_installs;
ALTER TABLE host_installs_new RENAME TO host_installs;
CREATE UNIQUE INDEX host_installs_live ON host_installs (automation_id) WHERE desired <> 'removed';
CREATE INDEX host_installs_automation ON host_installs (automation_id);
CREATE INDEX host_installs_host ON host_installs (host_id);

CREATE TABLE link_templates (
  install_id   TEXT    NOT NULL PRIMARY KEY,
  rev          INTEGER NOT NULL CHECK (rev >= 1),
  sha256       TEXT    NOT NULL CHECK (length(sha256) = 64),
  handoff_json TEXT    CHECK (handoff_json IS NULL OR json_type(handoff_json) = 'object'),
  intake_json  TEXT    CHECK (intake_json IS NULL OR json_type(intake_json) = 'object'),
  at           INTEGER NOT NULL
) STRICT;

CREATE TABLE link_automation_runs (
  seq        INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  arn_id     TEXT    NOT NULL UNIQUE,
  install_id TEXT    NOT NULL,
  generation INTEGER NOT NULL CHECK (generation >= 1)
) STRICT;

ALTER TABLE integration_host_grants ADD COLUMN credential TEXT NOT NULL DEFAULT 'sign-in'
  CHECK (credential IN ('sign-in', 'api'));
DROP INDEX integration_live_host;
CREATE UNIQUE INDEX integration_live_host ON integration_host_grants (account_id, host_id, credential)
  WHERE status <> 'revoked' AND account_id IS NOT NULL;
`,
};
