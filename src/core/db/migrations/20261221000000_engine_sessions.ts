import type { Migration } from './types';

/**
 * Sessions, runs, steps, the session log and its projections (L06 §2.2–§2.6; M3 freeze §2.4),
 * plus the R98 columns M1 left out: `conversations.active_session_id`,
 * `conversations.external_thread_key` (with its unique index) and `secure_forms.run_id`.
 *
 * `projections (name, version)` holds the projector's version marker (`messages`), so the
 * `kernel_meta` key `projections.messages` is not needed (R112).
 *
 * Omitted, each added by its owner later (R98 (b)):
 * - `host_id` and `mirror_of` stay plain TEXT: `hosts` is L24b (M10), which adds no FK to them.
 * - `runs.task_id` / `runs.automation_run_id` stay plain TEXT until L17/L18 (M7) create the tables.
 * - `steps.origin` is not created (L06 §11, core3#15).
 * - `message_attachments` is L14 (M4), with its FK to `messages`.
 * - `processes` is the next migration; `compactions`, `context_prunes` are M4 (L07).
 */
export const engineSessions: Migration = {
  id: '20261221000000_engine_sessions',
  sql: `
CREATE TABLE sessions (
  id                      TEXT    NOT NULL PRIMARY KEY,
  conversation_id         TEXT    NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  opened_reason           TEXT    NOT NULL
                            CHECK (opened_reason IN ('new', 'clear', 'handoff', 'rewind', 'fork', 'import')),
  seed                    TEXT    NOT NULL CHECK (seed IN ('empty', 'inherit', 'copy', 'handoff')),
  parent_session_id       TEXT    REFERENCES sessions (id) ON DELETE SET NULL,
  parent_seq              INTEGER,
  predecessor_session_id  TEXT    REFERENCES sessions (id) ON DELETE SET NULL,
  copy_state              TEXT    CHECK (copy_state IS NULL OR copy_state IN ('copying', 'done')),
  status                  TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed')),
  last_seq                INTEGER NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
  compaction_boundary_seq INTEGER,
  handoff_summary_blob    TEXT    REFERENCES blobs (id),
  host_id                 TEXT,
  mirror_of               TEXT,
  sync_state              TEXT    CHECK (sync_state IS NULL OR sync_state IN ('live', 'behind', 'detached')),
  created_at              INTEGER NOT NULL,
  closed_at               INTEGER
) STRICT;
CREATE INDEX sessions_conversation ON sessions (conversation_id, created_at);
CREATE UNIQUE INDEX sessions_one_active ON sessions (conversation_id) WHERE status = 'active';

CREATE TABLE runs (
  id                     TEXT    NOT NULL PRIMARY KEY,
  session_id             TEXT    NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  conversation_id        TEXT    NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  agent_id               TEXT    NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  status                 TEXT    NOT NULL DEFAULT 'queued' CHECK (status IN (
                           'queued', 'running', 'waiting_approval', 'waiting_input', 'paused',
                           'held', 'interrupted', 'completed', 'failed', 'cancelled')),
  hold_reason            TEXT    CHECK (hold_reason IS NULL OR hold_reason IN (
                           'agent-busy', 'task-limit', 'channel-limit', 'usage-limit', 'budget',
                           'offline', 'credentials', 'runtime-unavailable', 'agent-paused',
                           'approval-expired', 'worktree-busy', 'computer-busy', 'storage', 'home')),
  hold_until             INTEGER,
  resume_to              TEXT,
  pause_requested        INTEGER NOT NULL DEFAULT 0 CHECK (pause_requested IN (0, 1)),
  trigger                TEXT    NOT NULL CHECK (trigger IN (
                           'user', 'retry', 'task', 'automation', 'routine', 'channel', 'delegate',
                           'recovery')),
  initiating_principal   TEXT    NOT NULL,
  instruction_source     TEXT    NOT NULL DEFAULT 'owner'
                           CHECK (instruction_source IN ('owner', 'agent', 'external')),
  unattended             INTEGER NOT NULL DEFAULT 0 CHECK (unattended IN (0, 1)),
  input_message_id       TEXT,
  queue_ord              INTEGER NOT NULL,
  runtime                TEXT    NOT NULL,
  model_id               TEXT    NOT NULL,
  provider_connection_id TEXT    NOT NULL,
  effort                 TEXT    NOT NULL,
  permission_mode        TEXT    NOT NULL
                           CHECK (permission_mode IN ('plan', 'ask', 'auto-edit', 'full-access')),
  host_id                TEXT,
  retry_of_run_id        TEXT    REFERENCES runs (id) ON DELETE SET NULL,
  parent_run_id          TEXT    REFERENCES runs (id) ON DELETE SET NULL,
  root_run_id            TEXT    NOT NULL,
  depth                  INTEGER NOT NULL DEFAULT 0 CHECK (depth >= 0),
  chain_depth            INTEGER NOT NULL DEFAULT 0 CHECK (chain_depth >= 0),
  task_id                TEXT,
  automation_run_id      TEXT,
  steps_count            INTEGER NOT NULL DEFAULT 0 CHECK (steps_count >= 0),
  recovery_count         INTEGER NOT NULL DEFAULT 0 CHECK (recovery_count >= 0),
  error_code             TEXT,
  error_params           TEXT    CHECK (error_params IS NULL OR json_valid(error_params)),
  boot_id                TEXT,
  queued_at              INTEGER NOT NULL,
  started_at             INTEGER,
  ended_at               INTEGER,
  interrupted_at         INTEGER,
  held_since             INTEGER,
  updated_at             INTEGER NOT NULL,
  CHECK (status = 'held' OR hold_reason IS NULL)
) STRICT;
CREATE INDEX runs_agent_status ON runs (agent_id, status);
CREATE INDEX runs_session_queue ON runs (session_id, queue_ord);
CREATE INDEX runs_conversation ON runs (conversation_id);
CREATE INDEX runs_root ON runs (root_run_id);
CREATE INDEX runs_parent ON runs (parent_run_id);
CREATE INDEX runs_retry_of ON runs (retry_of_run_id);
CREATE INDEX runs_task ON runs (task_id);
CREATE INDEX runs_automation_run ON runs (automation_run_id);
CREATE INDEX runs_active ON runs (status)
  WHERE status IN ('queued', 'running', 'waiting_approval', 'waiting_input', 'paused', 'held', 'interrupted');

CREATE TABLE steps (
  id               TEXT    NOT NULL PRIMARY KEY,
  run_id           TEXT    NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
  session_id       TEXT    NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  ord              INTEGER NOT NULL CHECK (ord >= 0),
  kind             TEXT    NOT NULL CHECK (kind IN ('model', 'tool')),
  status           TEXT    NOT NULL CHECK (status IN (
                     'pending', 'awaiting_approval', 'running', 'done', 'failed', 'denied',
                     'cancelled', 'unknown', 'skipped')),
  message_id       TEXT,
  usage_event_id   TEXT,
  effective_effort TEXT,
  error_code       TEXT,
  created_at       INTEGER NOT NULL,
  ended_at         INTEGER
) STRICT;
CREATE UNIQUE INDEX steps_run_ord ON steps (run_id, ord);
CREATE INDEX steps_session ON steps (session_id);
CREATE INDEX steps_open ON steps (status)
  WHERE status IN ('pending', 'awaiting_approval', 'running', 'unknown');

CREATE TABLE session_events (
  session_id TEXT    NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  seq        INTEGER NOT NULL CHECK (seq >= 1),
  type       TEXT    NOT NULL,
  v          INTEGER NOT NULL CHECK (v >= 1),
  at         INTEGER NOT NULL,
  principal  TEXT    NOT NULL,
  run_id     TEXT,
  step_id    TEXT,
  message_id TEXT,
  payload    TEXT    NOT NULL CHECK (json_valid(payload) AND length(CAST(payload AS BLOB)) <= 65536),
  PRIMARY KEY (session_id, seq)
) STRICT, WITHOUT ROWID;
CREATE INDEX session_events_run ON session_events (run_id);
CREATE INDEX session_events_message ON session_events (message_id);

CREATE TABLE projections (
  name       TEXT    NOT NULL PRIMARY KEY,
  version    INTEGER NOT NULL CHECK (version >= 1),
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE messages (
  id              TEXT    NOT NULL PRIMARY KEY,
  conversation_id TEXT    NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  session_id      TEXT    NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  ord             INTEGER NOT NULL CHECK (ord >= 0),
  run_id          TEXT,
  author_kind     TEXT    NOT NULL CHECK (author_kind IN ('user', 'agent', 'system')),
  author_agent_id TEXT,
  status          TEXT    NOT NULL CHECK (status IN (
                    'streaming', 'complete', 'stopped', 'failed', 'superseded', 'deleted')),
  branch          TEXT    NOT NULL DEFAULT 'current' CHECK (branch IN ('current', 'rewound')),
  version_of      TEXT,
  copied_from_id  TEXT,
  blocks          TEXT    NOT NULL CHECK (json_valid(blocks)),
  reply_to_id     TEXT,
  notice          TEXT    CHECK (notice IS NULL OR json_valid(notice)),
  text            TEXT    NOT NULL DEFAULT '',
  first_seq       INTEGER NOT NULL,
  last_seq        INTEGER NOT NULL,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  CHECK ((author_kind = 'agent') = (author_agent_id IS NOT NULL))
) STRICT;
CREATE INDEX messages_conversation_ord ON messages (conversation_id, ord);
CREATE INDEX messages_session_seq ON messages (session_id, first_seq);
CREATE INDEX messages_run ON messages (run_id);
CREATE INDEX messages_reply_to ON messages (reply_to_id);
CREATE INDEX messages_version_of ON messages (version_of);

CREATE TABLE message_reactions (
  message_id TEXT    NOT NULL REFERENCES messages (id) ON DELETE CASCADE,
  emoji      TEXT    NOT NULL,
  actor      TEXT    NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, emoji, actor)
) STRICT;

CREATE TABLE checkpoints (
  id            TEXT    NOT NULL PRIMARY KEY,
  session_id    TEXT    NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  run_id        TEXT    NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
  kind          TEXT    NOT NULL CHECK (kind IN ('git', 'preimage')),
  worktree_id   TEXT,
  ref           TEXT,
  tree_sha      TEXT    CHECK (tree_sha IS NULL OR length(tree_sha) IN (40, 64)),
  end_tree_sha  TEXT    CHECK (end_tree_sha IS NULL OR length(end_tree_sha) IN (40, 64)),
  skipped_paths TEXT    NOT NULL DEFAULT '[]' CHECK (json_valid(skipped_paths)),
  status        TEXT    NOT NULL CHECK (status IN ('ok', 'skipped')),
  created_at    INTEGER NOT NULL,
  pruned_at     INTEGER
) STRICT;
CREATE INDEX checkpoints_session ON checkpoints (session_id);
CREATE INDEX checkpoints_run ON checkpoints (run_id);

CREATE TABLE file_preimages (
  checkpoint_id TEXT    NOT NULL REFERENCES checkpoints (id) ON DELETE CASCADE,
  path          TEXT    NOT NULL,
  blob_id       TEXT    REFERENCES blobs (id),
  mode          INTEGER,
  after_sha256  TEXT    CHECK (after_sha256 IS NULL OR length(after_sha256) = 64),
  PRIMARY KEY (checkpoint_id, path)
) STRICT;
CREATE INDEX file_preimages_blob ON file_preimages (blob_id);

ALTER TABLE conversations ADD COLUMN active_session_id TEXT REFERENCES sessions (id) ON DELETE SET NULL;
ALTER TABLE conversations ADD COLUMN external_thread_key TEXT;
CREATE UNIQUE INDEX conversations_external_thread_key
  ON conversations (external_thread_key) WHERE external_thread_key IS NOT NULL;
CREATE INDEX conversations_active_session ON conversations (active_session_id);

ALTER TABLE secure_forms ADD COLUMN run_id TEXT REFERENCES runs (id) ON DELETE CASCADE;
CREATE INDEX secure_forms_run ON secure_forms (run_id);
`,
};
