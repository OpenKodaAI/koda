import type { Migration } from './types';

export const forgeInit: Migration = {
  id: '20261224000300_forge_init',
  sql: `
CREATE TABLE review_notes (
  id              TEXT    NOT NULL PRIMARY KEY,
  scope           TEXT    NOT NULL,
  path            TEXT    NOT NULL,
  line            INTEGER NOT NULL CHECK (line>0),
  side            TEXT    NOT NULL CHECK (side IN ('old','new')),
  commit_sha      TEXT    CHECK (length(commit_sha) IN (40,64) AND commit_sha NOT GLOB '*[^a-fA-F0-9]*'),
  body            TEXT    NOT NULL CHECK (length(body) BETWEEN 1 AND 20000),
  author_kind     TEXT    NOT NULL CHECK (author_kind IN ('human','agent')),
  author_agent_id TEXT    REFERENCES agents (id) ON DELETE SET NULL,
  sent_at         INTEGER,
  sent_session_id TEXT    REFERENCES sessions (id) ON DELETE SET NULL,
  created_at      INTEGER NOT NULL
) STRICT;
CREATE INDEX review_notes_scope ON review_notes (scope, path);

CREATE TABLE pipeline_explanations (
  id          TEXT    NOT NULL PRIMARY KEY,
  repo_id     TEXT    NOT NULL REFERENCES repos (id) ON DELETE CASCADE,
  pipeline_id TEXT    NOT NULL,
  job_id      TEXT,
  agent_id    TEXT    REFERENCES agents (id) ON DELETE SET NULL,
  run_id      TEXT    REFERENCES runs (id) ON DELETE SET NULL,
  state       TEXT    NOT NULL CHECK (state IN ('running','done','failed')),
  summary     TEXT,
  created_at  INTEGER NOT NULL,
  UNIQUE (repo_id, pipeline_id, job_id)
) STRICT;
CREATE UNIQUE INDEX pipeline_explanations_all ON pipeline_explanations (repo_id, pipeline_id)
  WHERE job_id IS NULL;

-- Keep attribution even if a branch, author, account or worktree is no longer available.
CREATE TABLE koda_pulls (
  repo_id     TEXT    NOT NULL REFERENCES repos (id) ON DELETE CASCADE,
  number      INTEGER NOT NULL CHECK (number>0),
  branch      TEXT    NOT NULL,
  worktree_id TEXT,
  agent_id    TEXT,
  account_id  TEXT,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (repo_id, number)
) STRICT;

CREATE TABLE forge_objects (
  repo_id       TEXT    NOT NULL REFERENCES repos (id) ON DELETE CASCADE,
  kind          TEXT    NOT NULL CHECK (kind IN ('pull','pull_files','pull_timeline','checks','pipeline','job','issue','issue_comments')),
  key           TEXT    NOT NULL,
  state         TEXT,
  head_sha      TEXT    CHECK (length(head_sha) IN (40,64) AND head_sha NOT GLOB '*[^a-fA-F0-9]*'),
  sort_at       INTEGER NOT NULL,
  payload_json  TEXT    NOT NULL CHECK (json_valid(payload_json)),
  etag          TEXT,
  last_modified TEXT,
  fetched_at    INTEGER NOT NULL,
  PRIMARY KEY (repo_id, kind, key)
) STRICT;
CREATE INDEX forge_objects_list ON forge_objects (repo_id, kind, state, sort_at DESC);

CREATE TABLE forge_sync (
  repo_id        TEXT    NOT NULL REFERENCES repos (id) ON DELETE CASCADE,
  resource       TEXT    NOT NULL,
  account_id     TEXT,
  next_poll_at   INTEGER NOT NULL,
  interval_ms    INTEGER NOT NULL CHECK (interval_ms>=0),
  backoff_ms     INTEGER NOT NULL DEFAULT 0 CHECK (backoff_ms>=0),
  last_status    INTEGER,
  last_error     TEXT,
  rate_remaining INTEGER,
  rate_reset_at  INTEGER,
  PRIMARY KEY (repo_id, resource)
) STRICT;
CREATE INDEX forge_sync_due ON forge_sync (next_poll_at);
`,
};
