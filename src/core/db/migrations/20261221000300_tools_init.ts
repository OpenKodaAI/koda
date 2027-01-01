import type { Migration } from './types';

/**
 * The tool system (L08 §2.1–§2.5): `tool_definitions` (with its FTS5 index for tool search),
 * `tool_calls`, `shell_jobs`, `session_tools` and `agent_inputs`.
 *
 * `tool_definitions.mac` defaults to `'unsigned'` (R98 c): the boot upsert inserts rows before the
 * vault can sign them; the covered-write protocol (L03 §5.14) signs `classes_override` and `enabled`.
 * `tool_calls.tool_name` is not an FK (definitions can disappear, L08 §2.2).
 * `tool_definitions_fts` keeps its own copy of `name` and `description` (not external content):
 * the source's key is the TEXT `name`, and L02 AC 26 allows external content only over an
 * INTEGER PRIMARY KEY. Triggers keep the copy in step, keyed by `name`.
 *
 * Omitted: `tool_calls.approval_id` stays plain TEXT here and is not an FK, because `approvals`
 * is created by the next migration and SQLite cannot add an FK to an existing column. L09 owns
 * the link (`approvals.step_id`). `host_id` and `integration_account_id` stay plain TEXT until
 * `hosts` (M10) and integration accounts (L16, M5) exist.
 */
export const toolsInit: Migration = {
  id: '20261221000300_tools_init',
  sql: `
CREATE TABLE tool_definitions (
  name              TEXT    NOT NULL PRIMARY KEY CHECK (name GLOB '[a-z]*' AND length(name) <= 64
                              AND name NOT GLOB '*[^a-z0-9_]*'),
  origin            TEXT    NOT NULL CHECK (origin IN ('native', 'mcp', 'integration', 'runtime')),
  origin_ref        TEXT,
  group_key         TEXT    NOT NULL CHECK (group_key IN (
                      'files', 'shell', 'web', 'ui', 'memory', 'knowledge', 'skills', 'artifacts',
                      'tasks', 'delegation', 'channel', 'secrets', 'routines', 'git', 'forge',
                      'browser', 'computer', 'meta', 'mcp', 'integration')),
  description       TEXT    NOT NULL CHECK (length(description) <= 1024),
  input_schema      TEXT    NOT NULL CHECK (json_valid(input_schema)),
  output_schema     TEXT    CHECK (output_schema IS NULL OR json_valid(output_schema)),
  classes           TEXT    NOT NULL CHECK (json_valid(classes) AND json_type(classes) = 'array'),
  dynamic_classes   INTEGER NOT NULL DEFAULT 0 CHECK (dynamic_classes IN (0, 1)),
  classes_override  TEXT    CHECK (classes_override IS NULL
                              OR (json_valid(classes_override) AND json_type(classes_override) = 'array')),
  taints            INTEGER NOT NULL DEFAULT 0 CHECK (taints IN (0, 1)),
  persistence       TEXT    CHECK (persistence IS NULL
                              OR persistence IN ('memory', 'skill', 'routine', 'instructions')),
  secret_ref_args   TEXT    CHECK (secret_ref_args IS NULL OR json_valid(secret_ref_args)),
  deferred_default  INTEGER NOT NULL DEFAULT 0 CHECK (deferred_default IN (0, 1)),
  deferred_override INTEGER CHECK (deferred_override IS NULL OR deferred_override IN (0, 1)),
  timeout_ms        INTEGER NOT NULL CHECK (timeout_ms > 0),
  timeout_max_ms    INTEGER NOT NULL CHECK (timeout_max_ms >= timeout_ms),
  max_result_tokens INTEGER NOT NULL DEFAULT 8000 CHECK (max_result_tokens > 0),
  concurrency       TEXT    NOT NULL DEFAULT 'serial' CHECK (concurrency IN ('parallel', 'serial')),
  enabled           INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  definition_hash   TEXT    NOT NULL CHECK (length(definition_hash) = 64),
  token_estimate    INTEGER NOT NULL CHECK (token_estimate >= 0),
  updated_at        INTEGER NOT NULL,
  mac               TEXT    NOT NULL DEFAULT 'unsigned'
) STRICT;
CREATE INDEX tool_definitions_origin ON tool_definitions (origin, origin_ref);

CREATE VIRTUAL TABLE tool_definitions_fts USING fts5(
  name, description,
  tokenize = 'unicode61 remove_diacritics 2'
);
CREATE TRIGGER tool_definitions_after_insert AFTER INSERT ON tool_definitions
BEGIN
  INSERT INTO tool_definitions_fts (name, description) VALUES (NEW.name, NEW.description);
END;
CREATE TRIGGER tool_definitions_after_delete AFTER DELETE ON tool_definitions
BEGIN
  DELETE FROM tool_definitions_fts WHERE name = OLD.name;
END;
CREATE TRIGGER tool_definitions_after_update AFTER UPDATE OF name, description ON tool_definitions
BEGIN
  DELETE FROM tool_definitions_fts WHERE name = OLD.name;
  INSERT INTO tool_definitions_fts (name, description) VALUES (NEW.name, NEW.description);
END;

CREATE TABLE tool_calls (
  step_id                TEXT    NOT NULL PRIMARY KEY REFERENCES steps (id) ON DELETE CASCADE,
  run_id                 TEXT    NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
  session_id             TEXT    NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  agent_id               TEXT    NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  host_id                TEXT,
  executor               TEXT    NOT NULL DEFAULT 'koda' CHECK (executor IN ('koda', 'runtime')),
  tool_name              TEXT    NOT NULL,
  provider_call_id       TEXT,
  args_json              TEXT    NOT NULL CHECK (json_valid(args_json)
                                   AND length(CAST(args_json AS BLOB)) <= 65536),
  args_blob              TEXT    REFERENCES blobs (id),
  args_digest            TEXT    NOT NULL CHECK (length(args_digest) = 64),
  classes                TEXT    NOT NULL CHECK (json_valid(classes) AND json_type(classes) = 'array'),
  unknown_class          INTEGER NOT NULL DEFAULT 0 CHECK (unknown_class IN (0, 1)),
  status                 TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN (
                           'pending', 'awaiting_approval', 'running', 'done', 'failed', 'denied',
                           'cancelled', 'unknown', 'skipped')),
  decision               TEXT    CHECK (decision IS NULL OR decision IN ('allow', 'ask', 'deny')),
  decision_reason        TEXT,
  approval_id            TEXT,
  resolution             TEXT    CHECK (resolution IS NULL OR resolution IN ('happened', 'run_again', 'skip')),
  integration_account_id TEXT,
  target                 TEXT    CHECK (target IS NULL OR length(target) <= 512),
  view_kind              TEXT    NOT NULL,
  requested_at           INTEGER NOT NULL,
  started_at             INTEGER,
  ended_at               INTEGER,
  exit_code              INTEGER,
  error_code             TEXT,
  result_preview         TEXT    CHECK (result_preview IS NULL OR length(result_preview) <= 2000),
  result_blob            TEXT    REFERENCES blobs (id),
  result_bytes           INTEGER CHECK (result_bytes IS NULL OR result_bytes >= 0),
  truncated              INTEGER NOT NULL DEFAULT 0 CHECK (truncated IN (0, 1)),
  lost_bytes             INTEGER CHECK (lost_bytes IS NULL OR lost_bytes >= 0),
  untrusted              INTEGER NOT NULL DEFAULT 0 CHECK (untrusted IN (0, 1)),
  added                  INTEGER CHECK (added IS NULL OR added >= 0),
  removed                INTEGER CHECK (removed IS NULL OR removed >= 0)
) STRICT;
CREATE INDEX tool_calls_session ON tool_calls (session_id, requested_at);
CREATE INDEX tool_calls_run ON tool_calls (run_id);
CREATE INDEX tool_calls_tool ON tool_calls (tool_name, requested_at);
CREATE INDEX tool_calls_agent ON tool_calls (agent_id);
CREATE INDEX tool_calls_open ON tool_calls (status)
  WHERE status IN ('pending', 'awaiting_approval', 'running', 'unknown');

CREATE TABLE shell_jobs (
  id           TEXT    NOT NULL PRIMARY KEY,
  session_id   TEXT    NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  step_id      TEXT    NOT NULL REFERENCES tool_calls (step_id) ON DELETE CASCADE,
  host_id      TEXT,
  command      TEXT    NOT NULL,
  cwd          TEXT    NOT NULL,
  pid          INTEGER,
  pgid         INTEGER,
  pty          INTEGER NOT NULL DEFAULT 0 CHECK (pty IN (0, 1)),
  untrusted    INTEGER NOT NULL DEFAULT 0 CHECK (untrusted IN (0, 1)),
  status       TEXT    NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'exited', 'killed', 'lost')),
  exit_code    INTEGER,
  started_at   INTEGER NOT NULL,
  ended_at     INTEGER,
  expires_at   INTEGER NOT NULL,
  output_path  TEXT    NOT NULL,
  output_bytes INTEGER NOT NULL DEFAULT 0 CHECK (output_bytes >= 0)
) STRICT;
CREATE INDEX shell_jobs_session ON shell_jobs (session_id, status);
CREATE INDEX shell_jobs_step ON shell_jobs (step_id);

CREATE TABLE session_tools (
  session_id   TEXT    NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  tool_name    TEXT    NOT NULL,
  loaded_at    INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL,
  PRIMARY KEY (session_id, tool_name)
) STRICT;

CREATE TABLE agent_inputs (
  id          TEXT    NOT NULL PRIMARY KEY CHECK (id GLOB 'frm_*' OR id GLOB 'dec_*'),
  step_id     TEXT    NOT NULL REFERENCES tool_calls (step_id) ON DELETE CASCADE,
  run_id      TEXT    NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
  state       TEXT    NOT NULL DEFAULT 'pending'
                CHECK (state IN ('pending', 'answered', 'expired', 'cancelled')),
  expires_at  INTEGER,
  answer      TEXT    CHECK (answer IS NULL OR json_valid(answer)),
  answered_by TEXT,
  answered_at INTEGER,
  CHECK ((state = 'answered') = (answer IS NOT NULL))
) STRICT;
CREATE INDEX agent_inputs_run ON agent_inputs (run_id);
CREATE INDEX agent_inputs_step ON agent_inputs (step_id);
`,
};
