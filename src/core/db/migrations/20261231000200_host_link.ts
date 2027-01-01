import type { Migration } from './types';

/**
 * What the desktop knows of each host Core (L24b §2.3, §2.4, §2.8, §4.7).
 *
 * `host_runs` is the outbox and the only list of runs that a host may speak for: a page, an
 * approval, a cost and a home call are all checked against it. `host_approvals` holds how far the
 * copy of an approval came, because the approval itself knows no forwarding (R4478).
 */
export const hostLink: Migration = {
  id: '20261231000200_host_link',
  sql: `
CREATE TABLE host_sync (
  host_id            TEXT    NOT NULL PRIMARY KEY REFERENCES hosts (id) ON DELETE CASCADE,
  remote_data_dir_id TEXT,
  remote_change_seq  INTEGER NOT NULL DEFAULT 0 CHECK (remote_change_seq >= 0),
  usage_cursor       TEXT,
  last_sync_at       INTEGER,
  kill_switch_sent   TEXT    CHECK (kill_switch_sent IS NULL OR
                               kill_switch_sent IN ('engaged', 'off')),
  pending_closes     TEXT    NOT NULL DEFAULT '[]' CHECK (json_type(pending_closes) = 'array'),
  pending_deletes    TEXT    NOT NULL DEFAULT '[]' CHECK (json_type(pending_deletes) = 'array'),
  automation_cursor  TEXT,
  runs_cursor        INTEGER NOT NULL DEFAULT 0 CHECK (runs_cursor >= 0),
  reconciled_at      INTEGER,
  autonomy_sent      TEXT    CHECK (autonomy_sent IS NULL OR json_type(autonomy_sent) = 'object'),
  deferred_acked_seq INTEGER NOT NULL DEFAULT 0 CHECK (deferred_acked_seq >= 0)
) STRICT;

CREATE TABLE host_runs (
  run_id                TEXT    NOT NULL PRIMARY KEY REFERENCES runs (id) ON DELETE CASCADE,
  host_id               TEXT    NOT NULL REFERENCES hosts (id) ON DELETE CASCADE,
  session_id            TEXT    NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  kind                  TEXT    NOT NULL DEFAULT 'root'
                                CHECK (kind IN ('root', 'worker', 'autonomous', 'sub')),
  root_run_id           TEXT    NOT NULL,
  grants_run_id         TEXT    NOT NULL,
  caller_call_id        TEXT,
  state                 TEXT    NOT NULL DEFAULT 'outbox' CHECK (state IN (
                          'outbox', 'dispatching', 'accepted', 'tombstoned', 'rejected', 'ended')),
  input_json            TEXT    CHECK (input_json IS NULL OR json_type(input_json) = 'object'),
  bundle_sha256         TEXT    CHECK (bundle_sha256 IS NULL OR length(bundle_sha256) = 64),
  model_ids             TEXT    NOT NULL DEFAULT '[]' CHECK (json_type(model_ids) = 'array'),
  home_grants           TEXT    NOT NULL DEFAULT '{}' CHECK (json_type(home_grants) = 'object'),
  run_cap_micro_usd     INTEGER CHECK (run_cap_micro_usd IS NULL OR run_cap_micro_usd >= 0),
  period_cap_micro_usd  INTEGER CHECK (period_cap_micro_usd IS NULL OR period_cap_micro_usd >= 0),
  cap_basis             TEXT    NOT NULL CHECK (cap_basis IN ('billed', 'equivalent')),
  credentials_expire_at INTEGER,
  credentials_sent      INTEGER NOT NULL DEFAULT 0 CHECK (credentials_sent IN (0, 1)),
  pending_control       TEXT    CHECK (pending_control IS NULL OR pending_control = 'stop'),
  start_sent_at         INTEGER,
  dispatched_at         INTEGER,
  ended_at              INTEGER,
  created_at            INTEGER NOT NULL,
  CHECK (kind NOT IN ('root', 'autonomous') OR (root_run_id = run_id AND grants_run_id = run_id)),
  CHECK (caller_call_id IS NULL OR kind = 'worker'),
  -- What the host started itself never waits in the outbox (L24b §4.6 rule 5).
  CHECK (kind IN ('root', 'worker') OR state IN ('accepted', 'tombstoned', 'ended')),
  CHECK (state NOT IN ('rejected', 'ended') OR ended_at IS NOT NULL)
) STRICT;
CREATE INDEX host_runs_state ON host_runs (host_id, state);
CREATE INDEX host_runs_session ON host_runs (session_id);
CREATE INDEX host_runs_root ON host_runs (root_run_id);
CREATE UNIQUE INDEX host_runs_call ON host_runs (host_id, caller_call_id)
  WHERE caller_call_id IS NOT NULL;

CREATE TABLE host_approvals (
  approval_id TEXT    NOT NULL PRIMARY KEY REFERENCES approvals (id) ON DELETE CASCADE,
  host_id     TEXT    NOT NULL REFERENCES hosts (id) ON DELETE CASCADE,
  run_id      TEXT    NOT NULL,
  state       TEXT    NOT NULL DEFAULT 'pending' CHECK (state IN (
                'pending', 'forwarding', 'answered', 'expired', 'resolved')),
  answer_json TEXT    CHECK (answer_json IS NULL OR json_valid(answer_json)),
  answered_by TEXT,
  answered_at INTEGER,
  outcome     TEXT    CHECK (outcome IS NULL OR
                        outcome IN ('applied', 'expired', 'already_resolved')),
  reason      TEXT,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  CHECK ((answer_json IS NULL) = (answered_at IS NULL)),
  CHECK ((answered_by IS NULL) = (answered_at IS NULL)),
  CHECK (state NOT IN ('forwarding', 'answered') OR answer_json IS NOT NULL)
) STRICT;
CREATE INDEX host_approvals_open ON host_approvals (host_id, state)
  WHERE state IN ('pending', 'forwarding');
CREATE INDEX host_approvals_run ON host_approvals (run_id);

CREATE TABLE host_delegations (
  call_id       TEXT    NOT NULL PRIMARY KEY,
  host_id       TEXT    NOT NULL REFERENCES hosts (id) ON DELETE CASCADE,
  root_run_id   TEXT    NOT NULL,
  caller_run_id TEXT    NOT NULL,
  worker_run_id TEXT    REFERENCES runs (id) ON DELETE SET NULL,
  state         TEXT    NOT NULL CHECK (state IN ('running', 'result_owed', 'delivered')),
  detached      INTEGER NOT NULL DEFAULT 0 CHECK (detached IN (0, 1)),
  result_json   TEXT    CHECK (result_json IS NULL OR json_valid(result_json)),
  created_at    INTEGER NOT NULL,
  delivered_at  INTEGER,
  CHECK ((state = 'running') = (result_json IS NULL)),
  CHECK ((state = 'delivered') = (delivered_at IS NOT NULL))
) STRICT;
CREATE INDEX host_delegations_owed ON host_delegations (host_id, state) WHERE state <> 'delivered';
CREATE INDEX host_delegations_worker ON host_delegations (worker_run_id)
  WHERE worker_run_id IS NOT NULL;

CREATE TABLE host_home_calls (
  host_id      TEXT    NOT NULL REFERENCES hosts (id) ON DELETE CASCADE,
  call_id      TEXT    NOT NULL,
  service      TEXT    NOT NULL,
  root_run_id  TEXT    NOT NULL,
  run_id       TEXT    NOT NULL,
  replayed     INTEGER NOT NULL DEFAULT 0 CHECK (replayed IN (0, 1)),
  seq          INTEGER CHECK (seq IS NULL OR seq > 0),
  outcome      TEXT    NOT NULL CHECK (outcome IN (
                 'applied', 'pending_approval', 'denied', 'failed', 'needs_user', 'discarded')),
  result_json  TEXT    CHECK (result_json IS NULL OR json_valid(result_json)),
  payload_json TEXT    CHECK (payload_json IS NULL OR json_valid(payload_json)),
  at           INTEGER NOT NULL,
  PRIMARY KEY (host_id, call_id),
  CHECK ((replayed = 1) = (seq IS NOT NULL)),
  CHECK (outcome IN ('needs_user', 'pending_approval') OR payload_json IS NULL)
) STRICT;
CREATE INDEX host_home_calls_run ON host_home_calls (run_id);
CREATE INDEX host_home_calls_waiting ON host_home_calls (outcome, at)
  WHERE outcome IN ('needs_user', 'pending_approval');
`,
};
