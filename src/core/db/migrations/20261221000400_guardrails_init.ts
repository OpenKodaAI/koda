import type { Migration } from './types';

/**
 * The guardrails policy store (L09 §2.1–§2.4): rules, approvals, budgets and their per-period
 * state, the decision audit, taint, egress lists, the one-row `guardrail_state` and
 * `unsandboxed_targets`.
 *
 * Seeds: the `run` and `agent-day` budgets of L09 §5.13, the default egress lists of §5.11 and the
 * `guardrail_state` row. Every `mac` column defaults to `'unsigned'` (R98 c); the sealing step of
 * L03 §5.14 (code, Q3) signs the seeded rows at the first unlock.
 *
 * Omitted / not FKs:
 * - `approvals.retry_grant_json` is not a column: the retry grant lives in memory (L09 §2.2).
 * - `unsandboxed_targets` has no seeded row (absent = the compiled default, L09 §2.4).
 * - `guardrail_rules.automation_id`, `approvals.host_id`, `approvals.inbox_item_id` and
 *   `approvals.requesting_device_id` stay plain TEXT until their tables' owners add them
 *   (automations M7, hosts M10).
 * - `guardrail_decisions`, `run_urls`, `tainted_files`, `guardrail_first_use` and
 *   `guardrail_recipients` have no FKs: audit and taint marks outlive the rows they name.
 * - `tainted_files` is keyed by `(IFNULL(host_id, ''), path)` through a unique expression index,
 *   because SQLite cannot put an expression in a PRIMARY KEY.
 */
export const guardrailsInit: Migration = {
  id: '20261221000400_guardrails_init',
  sql: `
CREATE TABLE guardrail_rules (
  id                 TEXT    NOT NULL PRIMARY KEY,
  agent_id           TEXT    REFERENCES agents (id) ON DELETE CASCADE,
  automation_id      TEXT,
  effect             TEXT    NOT NULL CHECK (effect IN ('allow', 'ask')),
  matcher            TEXT    NOT NULL CHECK (json_valid(matcher)),
  tool_name          TEXT,
  applies_unattended INTEGER NOT NULL DEFAULT 0 CHECK (applies_unattended IN (0, 1)),
  status             TEXT    NOT NULL CHECK (status IN ('active', 'pending_confirmation', 'invalid')),
  source             TEXT    NOT NULL CHECK (source IN ('approval', 'settings', 'automation_editor')),
  approval_id        TEXT    REFERENCES approvals (id) ON DELETE SET NULL,
  created_by         TEXT    NOT NULL,
  enabled            INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  match_count        INTEGER NOT NULL DEFAULT 0 CHECK (match_count >= 0),
  last_matched_at    INTEGER,
  created_at         INTEGER NOT NULL,
  mac                TEXT    NOT NULL DEFAULT 'unsigned',
  CHECK (effect = 'allow' OR applies_unattended = 0)
) STRICT;
CREATE INDEX guardrail_rules_eval ON guardrail_rules (enabled, status, agent_id);
CREATE INDEX guardrail_rules_agent ON guardrail_rules (agent_id);
CREATE INDEX guardrail_rules_approval ON guardrail_rules (approval_id);

CREATE TABLE approvals (
  id                   TEXT    NOT NULL PRIMARY KEY,
  kind                 TEXT    NOT NULL CHECK (kind IN (
                         'tool', 'instructions.write', 'egress', 'limit', 'budget', 'memory.write',
                         'memory.delete', 'skill.write', 'remote_call', 'outcome_unknown')),
  answerable_by        TEXT    NOT NULL DEFAULT 'any' CHECK (answerable_by IN ('any', 'local-desktop')),
  blocking             INTEGER NOT NULL CHECK (blocking IN (0, 1)),
  run_id               TEXT    REFERENCES runs (id) ON DELETE CASCADE,
  session_id           TEXT    REFERENCES sessions (id) ON DELETE CASCADE,
  conversation_id      TEXT    REFERENCES conversations (id) ON DELETE CASCADE,
  message_id           TEXT,
  step_id              TEXT    REFERENCES tool_calls (step_id) ON DELETE CASCADE,
  agent_id             TEXT,
  requesting_device_id TEXT,
  subject_ref          TEXT,
  payload              TEXT,
  tool_name            TEXT,
  classes              TEXT    NOT NULL DEFAULT '[]' CHECK (json_valid(classes) AND json_type(classes) = 'array'),
  reason_codes         TEXT    NOT NULL CHECK (json_valid(reason_codes) AND json_type(reason_codes) = 'array'),
  target               TEXT    CHECK (target IS NULL OR length(target) <= 512 OR kind = 'egress'),
  details              TEXT    NOT NULL CHECK (json_valid(details) AND json_type(details) = 'array'),
  options              TEXT    NOT NULL CHECK (json_valid(options) AND json_type(options) = 'array'),
  always_offered       INTEGER NOT NULL DEFAULT 0 CHECK (always_offered IN (0, 1)),
  proposed_rule        TEXT    CHECK (proposed_rule IS NULL OR json_valid(proposed_rule)),
  unattended           INTEGER NOT NULL DEFAULT 0 CHECK (unattended IN (0, 1)),
  state                TEXT    NOT NULL DEFAULT 'pending'
                         CHECK (state IN ('pending', 'answered', 'expired', 'cancelled')),
  requested_at         INTEGER NOT NULL,
  expires_at           INTEGER,
  answered_at          INTEGER,
  answered_by          TEXT,
  answer               TEXT    CHECK (answer IS NULL OR answer IN (
                         'allow-once', 'always-allow', 'deny', 'continue', 'stop', 'extend',
                         'happened', 'run_again', 'skip')),
  resolution_reason    TEXT    CHECK (resolution_reason IS NULL OR resolution_reason IN (
                         'answered', 'expired', 'superseded', 'run_stopped', 'kill_switch',
                         'agent_deleted', 'core_restart')),
  rule_id              TEXT    REFERENCES guardrail_rules (id) ON DELETE SET NULL,
  inbox_item_id        TEXT,
  host_id              TEXT,
  CHECK (kind = 'remote_call' OR run_id IS NOT NULL),
  CHECK ((state = 'answered') = (answer IS NOT NULL))
) STRICT;
CREATE INDEX approvals_state_expiry ON approvals (state, expires_at);
CREATE INDEX approvals_session_state ON approvals (session_id, state);
CREATE INDEX approvals_run ON approvals (run_id);
CREATE INDEX approvals_kind_state ON approvals (kind, state);
CREATE INDEX approvals_conversation ON approvals (conversation_id);
CREATE INDEX approvals_step ON approvals (step_id);
CREATE INDEX approvals_rule ON approvals (rule_id);

CREATE TABLE budgets (
  id              TEXT    NOT NULL PRIMARY KEY,
  scope           TEXT    NOT NULL CHECK (scope IN ('run', 'agent-day', 'workspace-month')),
  agent_id        TEXT    REFERENCES agents (id) ON DELETE CASCADE,
  limit_micro_usd INTEGER NOT NULL CHECK (limit_micro_usd > 0),
  limit_tokens    INTEGER CHECK (limit_tokens IS NULL
                    OR (scope = 'run' AND limit_tokens BETWEEN 100000 AND 100000000)),
  basis           TEXT    NOT NULL CHECK (basis IN ('billable', 'equivalent')),
  warn_ratio      REAL    NOT NULL DEFAULT 0.8 CHECK (warn_ratio BETWEEN 0.5 AND 0.99),
  enabled         INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  mac             TEXT    NOT NULL DEFAULT 'unsigned',
  CHECK (scope <> 'workspace-month' OR agent_id IS NULL)
) STRICT;
CREATE UNIQUE INDEX budgets_scope_agent ON budgets (scope, IFNULL(agent_id, ''));
CREATE INDEX budgets_agent ON budgets (agent_id);
INSERT INTO budgets (id, scope, agent_id, limit_micro_usd, limit_tokens, basis, warn_ratio, enabled, created_at, updated_at) VALUES
  ('bud_00000000000000000000000001', 'run', NULL, 5000000, 2000000, 'equivalent', 0.8, 1, 0, 0),
  ('bud_00000000000000000000000002', 'agent-day', NULL, 25000000, NULL, 'billable', 0.8, 1, 0, 0);

CREATE TABLE budget_state (
  budget_id  TEXT    NOT NULL REFERENCES budgets (id) ON DELETE CASCADE,
  period_key TEXT    NOT NULL,
  state      TEXT    NOT NULL CHECK (state IN ('ok', 'warned', 'exceeded')),
  changed_at INTEGER NOT NULL,
  PRIMARY KEY (budget_id, period_key)
) STRICT;

CREATE TABLE run_budget_extensions (
  run_id          TEXT    NOT NULL PRIMARY KEY REFERENCES runs (id) ON DELETE CASCADE,
  extra_micro_usd INTEGER NOT NULL DEFAULT 0 CHECK (extra_micro_usd >= 0),
  extra_tokens    INTEGER NOT NULL DEFAULT 0 CHECK (extra_tokens >= 0)
) STRICT;

CREATE TABLE guardrail_decisions (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  at             INTEGER NOT NULL,
  run_id         TEXT    NOT NULL,
  step_id        TEXT,
  agent_id       TEXT    NOT NULL,
  principal      TEXT    NOT NULL,
  tool_name      TEXT    NOT NULL,
  classes        TEXT    NOT NULL CHECK (json_valid(classes)),
  effective_mode TEXT    NOT NULL,
  taint_state    TEXT    NOT NULL CHECK (taint_state IN ('clean', 'exposed', 'tainted')),
  unattended     INTEGER NOT NULL CHECK (unattended IN (0, 1)),
  decision       TEXT    NOT NULL CHECK (decision IN ('allow', 'ask', 'deny')),
  reason_codes   TEXT    NOT NULL CHECK (json_valid(reason_codes)),
  rule_id        TEXT,
  approval_id    TEXT,
  args_digest    TEXT    NOT NULL
) STRICT;
CREATE INDEX guardrail_decisions_at ON guardrail_decisions (at);
CREATE INDEX guardrail_decisions_run ON guardrail_decisions (run_id);

CREATE TABLE session_taint (
  session_id TEXT    NOT NULL PRIMARY KEY REFERENCES sessions (id) ON DELETE CASCADE,
  state      TEXT    NOT NULL CHECK (state IN ('exposed', 'tainted')),
  exposed_at INTEGER,
  tainted_at INTEGER,
  sources    TEXT    NOT NULL DEFAULT '[]'
               CHECK (json_valid(sources) AND json_array_length(sources) <= 50)
) STRICT;

CREATE TABLE run_urls (
  root_run_id TEXT    NOT NULL,
  url_hash    TEXT    NOT NULL CHECK (length(url_hash) = 64),
  url         TEXT    NOT NULL,
  source      TEXT    NOT NULL CHECK (source IN ('search', 'user')),
  at          INTEGER NOT NULL,
  PRIMARY KEY (root_run_id, url_hash)
) STRICT;

CREATE TABLE tainted_files (
  path       TEXT    NOT NULL,
  host_id    TEXT,
  sha256     TEXT    NOT NULL CHECK (length(sha256) = 64),
  session_id TEXT    NOT NULL,
  run_id     TEXT    NOT NULL,
  at         INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX tainted_files_key ON tainted_files (IFNULL(host_id, ''), path);
CREATE INDEX tainted_files_at ON tainted_files (at);

CREATE TABLE guardrail_first_use (
  agent_id    TEXT    NOT NULL,
  tool_name   TEXT    NOT NULL,
  class       TEXT    NOT NULL,
  approval_id TEXT,
  at          INTEGER NOT NULL,
  PRIMARY KEY (agent_id, tool_name, class)
) STRICT;

CREATE TABLE guardrail_recipients (
  agent_id       TEXT    NOT NULL,
  account_id     TEXT    NOT NULL,
  recipient_hash TEXT    NOT NULL CHECK (length(recipient_hash) = 64),
  first_at       INTEGER NOT NULL,
  count          INTEGER NOT NULL DEFAULT 1 CHECK (count >= 1),
  PRIMARY KEY (agent_id, account_id, recipient_hash)
) STRICT;

CREATE TABLE egress_hosts (
  id         INTEGER PRIMARY KEY,
  host       TEXT    NOT NULL CHECK (length(host) BETWEEN 1 AND 253 AND host = lower(host)),
  class      TEXT    NOT NULL CHECK (class IN ('fetch-only', 'write-capable')),
  scope      TEXT    NOT NULL CHECK (scope IN ('global', 'agent', 'repo')),
  scope_id   TEXT,
  source     TEXT    NOT NULL CHECK (source IN ('default', 'user')),
  created_at INTEGER NOT NULL,
  mac        TEXT    NOT NULL DEFAULT 'unsigned',
  CHECK ((scope = 'global') = (scope_id IS NULL))
) STRICT;
CREATE UNIQUE INDEX egress_hosts_key ON egress_hosts (host, scope, IFNULL(scope_id, ''));
INSERT INTO egress_hosts (host, class, scope, scope_id, source, created_at) VALUES
  ('pypi.org', 'fetch-only', 'global', NULL, 'default', 0),
  ('files.pythonhosted.org', 'fetch-only', 'global', NULL, 'default', 0),
  ('static.crates.io', 'fetch-only', 'global', NULL, 'default', 0),
  ('index.crates.io', 'fetch-only', 'global', NULL, 'default', 0),
  ('repo.maven.apache.org', 'fetch-only', 'global', NULL, 'default', 0),
  ('codeload.github.com', 'fetch-only', 'global', NULL, 'default', 0),
  ('objects.githubusercontent.com', 'fetch-only', 'global', NULL, 'default', 0),
  ('registry.npmjs.org', 'write-capable', 'global', NULL, 'default', 0),
  ('registry.yarnpkg.com', 'write-capable', 'global', NULL, 'default', 0),
  ('crates.io', 'write-capable', 'global', NULL, 'default', 0),
  ('rubygems.org', 'write-capable', 'global', NULL, 'default', 0),
  ('github.com', 'write-capable', 'global', NULL, 'default', 0),
  ('gitlab.com', 'write-capable', 'global', NULL, 'default', 0),
  ('proxy.golang.org', 'write-capable', 'global', NULL, 'default', 0),
  ('sum.golang.org', 'write-capable', 'global', NULL, 'default', 0);

CREATE TABLE guardrail_state (
  id             INTEGER PRIMARY KEY CHECK (id = 1),
  kill_engaged   INTEGER NOT NULL DEFAULT 0 CHECK (kill_engaged IN (0, 1)),
  engaged_at     INTEGER,
  engaged_by     TEXT,
  epoch          INTEGER NOT NULL DEFAULT 0 CHECK (epoch >= 0),
  row_versions   TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(row_versions)),
  review_pending INTEGER NOT NULL DEFAULT 0 CHECK (review_pending IN (0, 1)),
  mac            TEXT    NOT NULL DEFAULT 'unsigned'
) STRICT;
INSERT INTO guardrail_state (id, kill_engaged, epoch, row_versions, review_pending, mac)
  VALUES (1, 0, 0, '{}', 0, 'unsigned');

CREATE TABLE unsandboxed_targets (
  target_key        TEXT    NOT NULL PRIMARY KEY CHECK (target_key = 'local' OR target_key GLOB 'hst_*'),
  allow_unsandboxed INTEGER NOT NULL CHECK (allow_unsandboxed IN (0, 1)),
  ack_at            INTEGER,
  ack_source        TEXT    CHECK (ack_source IS NULL OR ack_source = 'guardrails' OR ack_source GLOB 'fac_*'),
  mac               TEXT    NOT NULL DEFAULT 'unsigned'
) STRICT;
`,
};
