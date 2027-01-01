import type { Migration } from './types';

/**
 * Work inside a channel (L19 §2.2–2.3): one request per user message and the workers Koda
 * supervises for it. The upgrade gives a lead row to channels created after the membership table
 * appeared and before anything wrote to it.
 */
export const channelWork: Migration = {
  id: '20261225000900_channel_work',
  sql: `
CREATE TABLE channel_requests (
  id               TEXT    NOT NULL PRIMARY KEY,
  conversation_id  TEXT    NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  mode             TEXT    NOT NULL CHECK (mode IN ('routed', 'mentioned', 'everyone')),
  root_run_id      TEXT,
  auto_assignments INTEGER NOT NULL DEFAULT 0 CHECK (auto_assignments >= 0),
  transferred      INTEGER NOT NULL DEFAULT 0 CHECK (transferred IN (0, 1)),
  state            TEXT    NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'settled', 'cancelled')),
  followup_run_id  TEXT,
  followup_round   INTEGER NOT NULL DEFAULT 0 CHECK (followup_round >= 0),
  created_at       INTEGER NOT NULL,
  settled_at       INTEGER,
  CHECK ((state = 'open') = (settled_at IS NULL))
) STRICT;
CREATE INDEX channel_requests_conversation ON channel_requests (conversation_id, state);
CREATE INDEX channel_requests_root ON channel_requests (root_run_id) WHERE root_run_id IS NOT NULL;
CREATE INDEX channel_requests_open ON channel_requests (created_at) WHERE state = 'open';

CREATE TABLE workers (
  run_id                 TEXT    NOT NULL PRIMARY KEY REFERENCES runs (id) ON DELETE CASCADE,
  worker_id              TEXT    NOT NULL,
  conversation_id        TEXT    NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  worker_conversation_id TEXT,
  session_id             TEXT    NOT NULL,
  request_id             TEXT    REFERENCES channel_requests (id) ON DELETE SET NULL,
  parent_run_id          TEXT,
  root_run_id            TEXT    NOT NULL,
  depth                  INTEGER NOT NULL CHECK (depth >= 0),
  origin                 TEXT    NOT NULL CHECK (origin IN ('channel_assign', 'delegate', 'mention')),
  agent_id               TEXT    REFERENCES agents (id) ON DELETE SET NULL,
  name                   TEXT    NOT NULL,
  provider_id            TEXT    NOT NULL,
  model_id               TEXT    NOT NULL,
  instruction            TEXT    NOT NULL CHECK (length(instruction) <= 8000),
  state                  TEXT    NOT NULL CHECK (state IN (
                           'queued', 'running', 'waiting', 'stopped', 'finished', 'failed', 'cancelled')),
  summary                TEXT    CHECK (summary IS NULL OR length(summary) <= 600),
  block_message_id       TEXT,
  block_index            INTEGER,
  synthesize             INTEGER NOT NULL DEFAULT 0 CHECK (synthesize IN (0, 1)),
  detached               INTEGER NOT NULL DEFAULT 0 CHECK (detached IN (0, 1)),
  deferred_call_id       TEXT,
  started_at             INTEGER,
  ended_at               INTEGER,
  CHECK (origin != 'mention' OR (block_message_id IS NULL AND block_index IS NULL)),
  CHECK ((block_message_id IS NULL) = (block_index IS NULL))
) STRICT;
CREATE INDEX workers_conversation ON workers (conversation_id, state);
CREATE INDEX workers_root ON workers (root_run_id);
CREATE INDEX workers_worker ON workers (worker_id);
CREATE INDEX workers_request ON workers (request_id) WHERE request_id IS NOT NULL;
CREATE INDEX workers_agent ON workers (agent_id) WHERE agent_id IS NOT NULL;
CREATE INDEX workers_queued ON workers (run_id) WHERE state = 'queued';
CREATE UNIQUE INDEX workers_deferred ON workers (deferred_call_id) WHERE deferred_call_id IS NOT NULL;

INSERT INTO conversation_members
  (conversation_id, agent_id, role, joined_at, joined_via, joined_by, position)
SELECT c.id, c.lead_agent_id, 'lead', c.created_at, 'created', 'system', 0
  FROM conversations c
 WHERE c.kind = 'channel' AND c.lead_agent_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM conversation_members m
                    WHERE m.conversation_id = c.id AND (m.role = 'lead' OR m.agent_id = c.lead_agent_id));
`,
};
