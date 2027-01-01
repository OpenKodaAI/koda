import type { Migration } from './types';

/**
 * The usage ledger (L21 §2.1–§2.3): `usage_events` (append-only facts, every §2.1 column),
 * `usage_hourly` (projection, nulls stored as `''` so they can be in the primary key) and
 * `usage_cumulative` (no writer until M6; created now so M6 needs no migration). CHECK lists are
 * written out (a test keeps them equal to `USAGE_PURPOSES` and the other contract enums).
 *
 * The ledger outlives connections, credentials, agents and runs, so no column has a foreign key
 * (snapshots carry the labels, L21 §2.1). Omitted for later milestones: `usage_alert_rules` and
 * `usage_alert_state` (M8).
 */
export const usageInit: Migration = {
  id: '20261218000200_usage_init',
  sql: `
CREATE TABLE usage_events (
  id                    TEXT    NOT NULL PRIMARY KEY,
  at                    INTEGER NOT NULL,
  started_at            INTEGER NOT NULL,
  idempotency_key       TEXT    NOT NULL,
  origin                TEXT    NOT NULL DEFAULT 'local' CHECK (origin IN ('local', 'host')),
  purpose               TEXT    NOT NULL CHECK (purpose IN ('chat', 'sub-agent', 'automation', 'routing', 'review', 'explain-failure', 'title', 'handoff', 'compaction', 'token-count', 'embedding', 'memory-consolidation', 'transcription', 'speech', 'ocr', 'probe', 'connection-test')),
  runtime               TEXT    NOT NULL CHECK (runtime IN ('native', 'claude-cli', 'codex', 'copilot', 'acp', 'embedder')),
  source                TEXT    NOT NULL CHECK (source IN ('api', 'subscription', 'local')),
  provider_id           TEXT,
  credential_id         TEXT,
  provider_brand        TEXT    NOT NULL,
  provider_label        TEXT    NOT NULL,
  model_id              TEXT    NOT NULL,
  model_slug            TEXT    NOT NULL,
  model_label           TEXT    NOT NULL,
  agent_id              TEXT,
  conversation_id       TEXT,
  session_id            TEXT,
  run_id                TEXT,
  step_id               TEXT,
  parent_run_id         TEXT,
  root_run_id           TEXT,
  task_id               TEXT,
  automation_id         TEXT,
  automation_run_id     TEXT,
  project_id            TEXT,
  host_id               TEXT,
  fallback_hop          INTEGER NOT NULL DEFAULT 0 CHECK (fallback_hop >= 0),
  mirror_flag           TEXT    CHECK (mirror_flag IS NULL OR mirror_flag IN ('model_not_in_bundle', 'cost_mismatch')),
  calls                 INTEGER CHECK (calls IS NULL OR calls >= 0),
  input_tokens          INTEGER NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  cache_read_tokens     INTEGER NOT NULL DEFAULT 0 CHECK (cache_read_tokens >= 0),
  cache_write_5m_tokens INTEGER NOT NULL DEFAULT 0 CHECK (cache_write_5m_tokens >= 0),
  cache_write_1h_tokens INTEGER NOT NULL DEFAULT 0 CHECK (cache_write_1h_tokens >= 0),
  output_tokens         INTEGER NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  reasoning_tokens      INTEGER NOT NULL DEFAULT 0 CHECK (reasoning_tokens >= 0),
  audio_in_tokens       INTEGER NOT NULL DEFAULT 0 CHECK (audio_in_tokens >= 0),
  audio_out_tokens      INTEGER NOT NULL DEFAULT 0 CHECK (audio_out_tokens >= 0),
  image_count           INTEGER NOT NULL DEFAULT 0 CHECK (image_count >= 0),
  tool_fees_json        TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(tool_fees_json)),
  tokens_total          INTEGER GENERATED ALWAYS AS (
                          input_tokens + cache_read_tokens + cache_write_5m_tokens
                          + cache_write_1h_tokens + output_tokens
                        ) STORED,
  cost_micro            INTEGER CHECK (cost_micro IS NULL OR cost_micro >= 0),
  cost_source           TEXT    NOT NULL CHECK (cost_source IN ('provider', 'computed', 'runtime', 'none')),
  billed_micro          INTEGER GENERATED ALWAYS AS (
                          CASE source WHEN 'api' THEN cost_micro ELSE 0 END
                        ) STORED,
  equivalent_micro      INTEGER GENERATED ALWAYS AS (
                          CASE source WHEN 'subscription' THEN cost_micro ELSE 0 END
                        ) STORED,
  price_rule_id         TEXT,
  price_rule_version    INTEGER,
  price_tier            INTEGER CHECK (price_tier IS NULL OR price_tier >= 0),
  estimated             INTEGER NOT NULL DEFAULT 0 CHECK (estimated IN (0, 1)),
  estimate_reason       TEXT    CHECK (estimate_reason IS NULL OR estimate_reason IN ('aborted', 'no-usage', 'partial')),
  status                TEXT    NOT NULL CHECK (status IN ('ok', 'error', 'aborted')),
  error_code            TEXT,
  latency_ms            INTEGER CHECK (latency_ms IS NULL OR latency_ms >= 0),
  ttft_ms               INTEGER CHECK (ttft_ms IS NULL OR ttft_ms >= 0),
  local_bucket          TEXT    NOT NULL,
  local_weekday         INTEGER NOT NULL CHECK (local_weekday BETWEEN 0 AND 6)
) STRICT;

CREATE UNIQUE INDEX usage_events_idempotency_key ON usage_events (idempotency_key);
CREATE INDEX usage_events_at ON usage_events (at);
CREATE INDEX usage_events_agent_at ON usage_events (agent_id, at);
CREATE INDEX usage_events_provider_at ON usage_events (provider_id, at);
CREATE INDEX usage_events_model_at ON usage_events (model_id, at);
CREATE INDEX usage_events_project_at ON usage_events (project_id, at);
CREATE INDEX usage_events_session ON usage_events (session_id);
CREATE INDEX usage_events_run ON usage_events (run_id);
CREATE INDEX usage_events_root_run ON usage_events (root_run_id);
CREATE INDEX usage_events_automation_run ON usage_events (automation_run_id);
CREATE INDEX usage_events_task ON usage_events (task_id);
CREATE INDEX usage_events_local_bucket ON usage_events (local_bucket);

CREATE TABLE usage_hourly (
  local_bucket       TEXT    NOT NULL,
  provider_id        TEXT    NOT NULL DEFAULT '',
  credential_id      TEXT    NOT NULL DEFAULT '',
  model_id           TEXT    NOT NULL DEFAULT '',
  agent_id           TEXT    NOT NULL DEFAULT '',
  project_id         TEXT    NOT NULL DEFAULT '',
  source             TEXT    NOT NULL,
  purpose            TEXT    NOT NULL,
  local_weekday      INTEGER NOT NULL CHECK (local_weekday BETWEEN 0 AND 6),
  rows               INTEGER NOT NULL DEFAULT 0,
  requests           INTEGER NOT NULL DEFAULT 0,
  cli_turns          INTEGER NOT NULL DEFAULT 0,
  input_tokens       INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens  INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens      INTEGER NOT NULL DEFAULT 0,
  tokens_total       INTEGER NOT NULL DEFAULT 0,
  billed_micro       INTEGER NOT NULL DEFAULT 0,
  equivalent_micro   INTEGER NOT NULL DEFAULT 0,
  unpriced           INTEGER NOT NULL DEFAULT 0,
  estimated          INTEGER NOT NULL DEFAULT 0,
  provider_brand     TEXT    NOT NULL DEFAULT '',
  provider_label     TEXT    NOT NULL DEFAULT '',
  model_label        TEXT    NOT NULL DEFAULT '',
  PRIMARY KEY (local_bucket, provider_id, credential_id, model_id, agent_id, project_id, source, purpose)
) STRICT;

CREATE TABLE usage_cumulative (
  runtime     TEXT    NOT NULL,
  thread_ref  TEXT    NOT NULL,
  model_slug  TEXT    NOT NULL,
  totals_json TEXT    NOT NULL CHECK (json_valid(totals_json)),
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (runtime, thread_ref, model_slug)
) STRICT;
`,
};
