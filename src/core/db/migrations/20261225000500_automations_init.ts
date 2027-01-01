import type { Migration } from './types';

/**
 * Automations and routines share one table (L18 §2.1–2.2): a `rtn_` row belongs to its agent, an
 * `aut_` row to the workspace. The three unique indexes on runs are what makes one occurrence fire
 * once: the instant, the local wall-clock occurrence and the event or delivery. Tokens and cost
 * stay in the usage ledger.
 */
export const automationsInit: Migration = {
  id: '20261225000500_automations_init',
  sql: `
CREATE TABLE automations (
  id                          TEXT    NOT NULL PRIMARY KEY,
  owner_kind                  TEXT    NOT NULL CHECK (owner_kind IN ('workspace', 'agent')),
  agent_id                    TEXT    REFERENCES agents (id) ON DELETE SET NULL,
  name                        TEXT    NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description                 TEXT    NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  prompt                      TEXT    NOT NULL CHECK (length(prompt) BETWEEN 1 AND 20000),
  trigger_kind                TEXT    NOT NULL CHECK (trigger_kind IN ('schedule', 'event', 'webhook')),
  trigger_label               TEXT    NOT NULL DEFAULT '' CHECK (length(trigger_label) <= 80),
  cron                        TEXT,
  tz                          TEXT,
  missed_policy               TEXT    NOT NULL DEFAULT 'run-once'
                                CHECK (missed_policy IN ('skip', 'run-once', 'catch-up')),
  catch_up_max                INTEGER NOT NULL DEFAULT 3 CHECK (catch_up_max BETWEEN 1 AND 10),
  overlap                     TEXT    NOT NULL CHECK (overlap IN ('skip', 'queue')),
  event_source                TEXT,
  event_account_id            TEXT    REFERENCES integration_accounts (id) ON DELETE SET NULL,
  event_name                  TEXT,
  event_scope                 TEXT    CHECK (event_scope IS NULL OR json_valid(event_scope)),
  event_delivery              TEXT    NOT NULL DEFAULT 'auto'
                                CHECK (event_delivery IN ('auto', 'poll', 'webhook', 'stream')),
  filter                      TEXT    NOT NULL DEFAULT '' CHECK (length(filter) <= 512),
  payload_is_request          INTEGER NOT NULL DEFAULT 0 CHECK (payload_is_request IN (0, 1)),
  webhook_token               TEXT    UNIQUE,
  webhook_secret_ref          TEXT    CHECK (webhook_secret_ref IS NULL
                                OR webhook_secret_ref GLOB 'secret://sec_*'),
  webhook_scheme              TEXT    NOT NULL DEFAULT 'koda'
                                CHECK (webhook_scheme IN ('koda', 'standard', 'github')),
  thread_path                 TEXT,
  precheck_argv               TEXT    CHECK (precheck_argv IS NULL OR json_valid(precheck_argv)),
  precheck_cwd                TEXT,
  skip_if_unchanged           INTEGER NOT NULL DEFAULT 0 CHECK (skip_if_unchanged IN (0, 1)),
  destination_kind            TEXT    NOT NULL DEFAULT 'inbox'
                                CHECK (destination_kind IN ('conversation', 'inbox', 'none')),
  destination_conversation_id TEXT    REFERENCES conversations (id) ON DELETE SET NULL,
  destination_label           TEXT    NOT NULL DEFAULT '',
  model_id                    TEXT,
  max_run_seconds             INTEGER NOT NULL DEFAULT 600 CHECK (max_run_seconds >= 120),
  max_runs_per_hour           INTEGER NOT NULL DEFAULT 20 CHECK (max_runs_per_hour BETWEEN 1 AND 200),
  host_id                     TEXT,
  runs_on_host                INTEGER NOT NULL DEFAULT 0 CHECK (runs_on_host IN (0, 1)),
  rev                         INTEGER NOT NULL DEFAULT 1 CHECK (rev >= 1),
  run_conversation_id         TEXT    REFERENCES conversations (id) ON DELETE SET NULL,
  enabled                     INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  paused_reason               TEXT    CHECK (paused_reason IS NULL OR paused_reason IN (
                                'user', 'failures', 'agent-missing', 'agent-archived',
                                'needs-confirmation', 'integration', 'secret', 'import')),
  paused_on                   TEXT    CHECK (paused_on IS NULL OR paused_on = 'desktop'
                                OR paused_on GLOB 'host:hst_*'),
  author_kind                 TEXT    NOT NULL DEFAULT 'user' CHECK (author_kind IN ('user', 'agent')),
  author_run_id               TEXT,
  origin_mode_cap             TEXT    CHECK (origin_mode_cap IS NULL OR origin_mode_cap IN (
                                'plan', 'ask', 'auto-edit', 'full-access')),
  chain_depth                 INTEGER NOT NULL DEFAULT 0 CHECK (chain_depth >= 0),
  handoff_after               INTEGER,
  consecutive_failures        INTEGER NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  last_scheduled_at           INTEGER,
  next_run_at                 INTEGER,
  last_fingerprint            TEXT,
  created_at                  INTEGER NOT NULL,
  updated_at                  INTEGER NOT NULL,
  CHECK (owner_kind = CASE substr(id, 1, 4)
    WHEN 'rtn_' THEN 'agent' WHEN 'aut_' THEN 'workspace' ELSE '' END),
  CHECK (trigger_kind != 'schedule' OR (cron IS NOT NULL AND tz IS NOT NULL)),
  CHECK (trigger_kind != 'event' OR (event_source IS NOT NULL AND event_name IS NOT NULL)),
  CHECK (trigger_kind != 'webhook' OR webhook_token IS NOT NULL
    OR (author_kind = 'agent' AND enabled = 0)),
  CHECK (skip_if_unchanged = 0 OR precheck_argv IS NOT NULL),
  CHECK (enabled = 0 OR paused_reason IS NULL),
  CHECK (author_kind = 'user' OR owner_kind = 'agent')
) STRICT;
CREATE INDEX automations_due ON automations (enabled, next_run_at);
CREATE INDEX automations_event ON automations (event_source, event_account_id, event_name)
  WHERE enabled = 1;
CREATE INDEX automations_agent ON automations (agent_id);
CREATE INDEX automations_owner ON automations (owner_kind);
CREATE INDEX automations_host ON automations (host_id) WHERE runs_on_host = 1;
CREATE INDEX automations_account ON automations (event_account_id) WHERE event_account_id IS NOT NULL;
CREATE INDEX automations_destination ON automations (destination_conversation_id)
  WHERE destination_conversation_id IS NOT NULL;
CREATE INDEX automations_conversation ON automations (run_conversation_id)
  WHERE run_conversation_id IS NOT NULL;

CREATE TABLE automation_runs (
  id                TEXT    NOT NULL PRIMARY KEY,
  automation_id     TEXT    NOT NULL REFERENCES automations (id) ON DELETE CASCADE,
  cause             TEXT    NOT NULL CHECK (cause IN (
                      'schedule', 'event', 'webhook', 'manual', 'test', 'catch-up')),
  scheduled_at      INTEGER,
  local_occurrence  TEXT    CHECK (local_occurrence IS NULL OR local_occurrence GLOB
                      '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]'),
  missed_from       INTEGER,
  missed_to         INTEGER,
  missed_count      INTEGER CHECK (missed_count IS NULL OR missed_count > 0),
  trigger_ref       TEXT,
  status            TEXT    NOT NULL CHECK (status IN (
                      'queued', 'prechecking', 'running', 'success', 'failed', 'skipped', 'cancelled')),
  skip_reason       TEXT    CHECK (skip_reason IS NULL OR skip_reason IN (
                      'precheck', 'unchanged', 'no-update', 'overlap', 'missed', 'rate-limit', 'loop',
                      'agent-paused', 'kill-switch', 'audience')),
  created_at        INTEGER NOT NULL,
  started_at        INTEGER,
  ended_at          INTEGER,
  active_seconds    INTEGER NOT NULL DEFAULT 0 CHECK (active_seconds >= 0),
  session_id        TEXT    REFERENCES sessions (id) ON DELETE SET NULL,
  run_id            TEXT    REFERENCES runs (id) ON DELETE SET NULL,
  summary           TEXT    CHECK (summary IS NULL OR length(summary) <= 280),
  output_message_id TEXT,
  inbox_item_id     TEXT,
  error             TEXT    CHECK (error IS NULL OR json_valid(error)),
  payload_blob      TEXT,
  fingerprint       TEXT,
  chain_depth       INTEGER NOT NULL DEFAULT 0 CHECK (chain_depth >= 0),
  tainted           INTEGER NOT NULL DEFAULT 0 CHECK (tainted IN (0, 1)),
  origin            TEXT    NOT NULL DEFAULT 'local' CHECK (origin IN ('local', 'host')),
  host_id           TEXT,
  delivered_at      INTEGER,
  occurrence_key    TEXT,
  dup_of_run_id     TEXT,
  CHECK ((status = 'skipped') = (skip_reason IS NOT NULL)),
  CHECK ((ended_at IS NOT NULL) = (status IN ('success', 'failed', 'skipped', 'cancelled')))
) STRICT;
CREATE UNIQUE INDEX automation_runs_instant ON automation_runs (automation_id, scheduled_at)
  WHERE scheduled_at IS NOT NULL;
CREATE UNIQUE INDEX automation_runs_local ON automation_runs (automation_id, local_occurrence)
  WHERE local_occurrence IS NOT NULL;
CREATE UNIQUE INDEX automation_runs_trigger ON automation_runs (automation_id, trigger_ref)
  WHERE trigger_ref IS NOT NULL;
CREATE INDEX automation_runs_occurrence ON automation_runs (automation_id, occurrence_key)
  WHERE occurrence_key IS NOT NULL;
CREATE INDEX automation_runs_recent ON automation_runs (automation_id, created_at DESC);
CREATE INDEX automation_runs_open ON automation_runs (status)
  WHERE status IN ('queued', 'prechecking', 'running');
CREATE INDEX automation_runs_run ON automation_runs (run_id) WHERE run_id IS NOT NULL;
CREATE INDEX automation_runs_session ON automation_runs (session_id) WHERE session_id IS NOT NULL;

CREATE TABLE webhook_deliveries (
  automation_id TEXT    NOT NULL REFERENCES automations (id) ON DELETE CASCADE,
  delivery_id   TEXT    NOT NULL,
  received_at   INTEGER NOT NULL,
  outcome       TEXT    NOT NULL CHECK (outcome IN ('accepted', 'filtered')),
  status_code   INTEGER NOT NULL,
  size          INTEGER NOT NULL CHECK (size >= 0),
  expires_at    INTEGER NOT NULL,
  PRIMARY KEY (automation_id, delivery_id)
) STRICT;
CREATE INDEX webhook_deliveries_expiry ON webhook_deliveries (expires_at);
`,
};
