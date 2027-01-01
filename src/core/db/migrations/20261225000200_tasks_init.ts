import type { Migration } from './types';

/**
 * Tasks and what hangs from one (L17 §2.1–2.3). `status` repeats the category of `state_id` and is
 * written in the same statement. Rows that point at a run or a conversation go with it; the task
 * itself is never deleted (L17 §5.9). `task_key_counter` keeps keys from being used twice.
 */
export const tasksInit: Migration = {
  id: '20261225000200_tasks_init',
  sql: `
CREATE TABLE tasks (
  id                   TEXT    NOT NULL PRIMARY KEY,
  key_n                INTEGER NOT NULL UNIQUE CHECK (key_n > 0),
  title                TEXT    NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  description          TEXT    NOT NULL DEFAULT '' CHECK (length(description) <= 50000),
  state_id             TEXT    NOT NULL REFERENCES workflow_states (id) ON DELETE RESTRICT,
  status               TEXT    NOT NULL CHECK (status IN (
    'backlog', 'needs-you', 'planned', 'in-progress', 'in-review', 'done', 'cancelled')),
  pre_wait_state_id    TEXT    REFERENCES workflow_states (id) ON DELETE SET NULL,
  rank                 TEXT    NOT NULL,
  priority             TEXT    NOT NULL DEFAULT 'none'
                         CHECK (priority IN ('urgent', 'high', 'medium', 'low', 'none')),
  assignee_agent_id    TEXT    REFERENCES agents (id) ON DELETE SET NULL,
  waiting_reason       TEXT    CHECK (waiting_reason IS NULL OR length(waiting_reason) <= 500),
  repo_id              TEXT    REFERENCES repos (id) ON DELETE SET NULL,
  host_id              TEXT,
  source               TEXT    NOT NULL DEFAULT 'koda'
                         CHECK (source IN ('koda', 'github', 'gitlab', 'linear', 'jira')),
  external_ref         TEXT,
  external_key         TEXT,
  external_url         TEXT,
  external_link_id     TEXT    REFERENCES task_source_links (id) ON DELETE SET NULL,
  external_account_id  TEXT    REFERENCES integration_accounts (id) ON DELETE SET NULL,
  external_updated_at  INTEGER,
  external_state_id    TEXT,
  external_assignee    TEXT    CHECK (external_assignee IS NULL OR json_valid(external_assignee)),
  external_hashes      TEXT    CHECK (external_hashes IS NULL OR json_valid(external_hashes)),
  external_field_times TEXT    CHECK (external_field_times IS NULL OR json_valid(external_field_times)),
  due_at               INTEGER,
  origin_principal     TEXT    NOT NULL,
  origin_source        TEXT    NOT NULL DEFAULT 'owner' CHECK (origin_source IN ('owner', 'agent')),
  origin_run_id        TEXT,
  origin_root_run_id   TEXT,
  origin_tainted       INTEGER NOT NULL DEFAULT 0 CHECK (origin_tainted IN (0, 1)),
  origin_mode_cap      TEXT    CHECK (origin_mode_cap IS NULL OR origin_mode_cap IN (
                         'plan', 'ask', 'auto-edit', 'full-access')),
  chain_depth          INTEGER NOT NULL DEFAULT 0 CHECK (chain_depth >= 0),
  routing_principal    TEXT,
  version              INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL,
  closed_at            INTEGER,
  CHECK ((source = 'koda') = (external_ref IS NULL)),
  CHECK (waiting_reason IS NULL OR status = 'needs-you'),
  CHECK ((closed_at IS NOT NULL) = (status IN ('done', 'cancelled')))
) STRICT;
CREATE INDEX tasks_board ON tasks (state_id, rank);
CREATE INDEX tasks_status ON tasks (status, updated_at DESC);
CREATE INDEX tasks_assignee ON tasks (assignee_agent_id, status);
CREATE UNIQUE INDEX tasks_external ON tasks (source, external_ref) WHERE external_ref IS NOT NULL;
CREATE INDEX tasks_link ON tasks (external_link_id) WHERE external_link_id IS NOT NULL;
CREATE INDEX tasks_account ON tasks (external_account_id) WHERE external_account_id IS NOT NULL;
CREATE INDEX tasks_repo ON tasks (repo_id) WHERE repo_id IS NOT NULL;
CREATE INDEX tasks_due ON tasks (due_at) WHERE due_at IS NOT NULL;
CREATE INDEX tasks_origin_root ON tasks (origin_root_run_id) WHERE origin_root_run_id IS NOT NULL;
CREATE INDEX tasks_pre_wait ON tasks (pre_wait_state_id) WHERE pre_wait_state_id IS NOT NULL;

CREATE TABLE task_key_counter (
  id     INTEGER PRIMARY KEY CHECK (id = 1),
  last_n INTEGER NOT NULL CHECK (last_n >= 0)
) STRICT;
INSERT INTO task_key_counter (id, last_n) VALUES (1, 0);

CREATE TABLE task_labels (
  task_id  TEXT    NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  name     TEXT    NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  position INTEGER NOT NULL CHECK (position >= 0),
  origin   TEXT    NOT NULL DEFAULT 'koda' CHECK (origin IN ('koda', 'upstream')),
  PRIMARY KEY (task_id, name)
) STRICT;
CREATE INDEX task_labels_name ON task_labels (name);

CREATE TABLE task_subtasks (
  id         TEXT    NOT NULL PRIMARY KEY,
  task_id    TEXT    NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  title      TEXT    NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  done       INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)),
  position   INTEGER NOT NULL CHECK (position >= 0),
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX task_subtasks_order ON task_subtasks (task_id, position);

CREATE TABLE task_links (
  id       TEXT    NOT NULL PRIMARY KEY,
  task_id  TEXT    NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  kind     TEXT    NOT NULL CHECK (kind IN ('conversation', 'pull-request', 'issue', 'url')),
  label    TEXT    NOT NULL CHECK (length(label) <= 120),
  href     TEXT    NOT NULL CHECK (length(href) BETWEEN 1 AND 2048),
  position INTEGER NOT NULL CHECK (position >= 0),
  UNIQUE (task_id, href)
) STRICT;

CREATE TABLE task_events (
  id              TEXT    NOT NULL PRIMARY KEY,
  task_id         TEXT    NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  at              INTEGER NOT NULL,
  actor_kind      TEXT    NOT NULL CHECK (actor_kind IN ('user', 'agent', 'system', 'external')),
  actor_agent_id  TEXT,
  external_author TEXT    CHECK (external_author IS NULL OR length(external_author) <= 80),
  external_id     TEXT,
  code            TEXT    NOT NULL,
  text            TEXT    CHECK (text IS NULL OR length(text) <= 10000),
  mentions        TEXT    NOT NULL DEFAULT '[]' CHECK (json_valid(mentions)),
  via             TEXT    CHECK (via IS NULL OR via IN (
    'agent-started', 'agent-question', 'agent-finished', 'agent-failed', 'branch-created', 'pr-draft',
    'pr-opened', 'review-requested', 'changes-requested', 'pr-approved', 'checks-failed', 'pr-merged',
    'pr-closed', 'external')),
  dedup_key       TEXT,
  cause_event_seq INTEGER,
  from_state_id   TEXT,
  undone_at       INTEGER,
  push_state      TEXT    CHECK (push_state IS NULL OR push_state IN (
                    'koda-only', 'pending', 'awaiting-user', 'sending', 'sent', 'discarded')),
  CHECK (actor_kind = 'agent' OR actor_agent_id IS NULL)
) STRICT;
CREATE INDEX task_events_at ON task_events (task_id, at);
CREATE UNIQUE INDEX task_events_trigger ON task_events (task_id, via, dedup_key) WHERE via IS NOT NULL;
CREATE UNIQUE INDEX task_events_external ON task_events (task_id, external_id)
  WHERE external_id IS NOT NULL;

CREATE TABLE task_runs (
  run_id          TEXT    NOT NULL PRIMARY KEY REFERENCES runs (id) ON DELETE CASCADE,
  task_id         TEXT    NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  agent_id        TEXT    NOT NULL,
  conversation_id TEXT    NOT NULL,
  started_by      TEXT    NOT NULL,
  started_at      INTEGER NOT NULL,
  ended_at        INTEGER,
  outcome         TEXT    CHECK (outcome IS NULL OR outcome IN ('finished', 'failed', 'stopped')),
  CHECK ((ended_at IS NULL) = (outcome IS NULL))
) STRICT;
CREATE INDEX task_runs_task ON task_runs (task_id, started_at DESC);
CREATE INDEX task_runs_agent ON task_runs (agent_id, ended_at);
CREATE UNIQUE INDEX task_runs_active ON task_runs (task_id) WHERE ended_at IS NULL;

CREATE TABLE task_conversations (
  task_id         TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  agent_id        TEXT NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, agent_id)
) STRICT;
CREATE INDEX task_conversations_agent ON task_conversations (agent_id);
CREATE INDEX task_conversations_conversation ON task_conversations (conversation_id);

CREATE TABLE task_link_suggestions (
  id         TEXT    NOT NULL PRIMARY KEY,
  task_id    TEXT    NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  repo_id    TEXT    NOT NULL,
  kind       TEXT    NOT NULL CHECK (kind IN ('branch', 'pull-request')),
  ref        TEXT    NOT NULL,
  found_in   TEXT    NOT NULL CHECK (found_in IN ('branch', 'title', 'body')),
  state      TEXT    NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'accepted', 'dismissed')),
  created_at INTEGER NOT NULL,
  UNIQUE (task_id, repo_id, kind, ref)
) STRICT;
CREATE INDEX task_link_suggestions_state ON task_link_suggestions (task_id, state);

CREATE TABLE task_development (
  task_id           TEXT    NOT NULL PRIMARY KEY REFERENCES tasks (id) ON DELETE CASCADE,
  repo_id           TEXT,
  branch_name       TEXT,
  worktree_id       TEXT    REFERENCES worktrees (id) ON DELETE SET NULL,
  branch_commits    INTEGER CHECK (branch_commits IS NULL OR branch_commits >= 0),
  pr_number         INTEGER CHECK (pr_number IS NULL OR pr_number > 0),
  pr_title          TEXT,
  pr_href           TEXT,
  pr_stage          TEXT    CHECK (pr_stage IS NULL OR pr_stage IN (
                      'draft', 'open', 'review-requested', 'changes-requested', 'approved', 'merged',
                      'closed')),
  pr_checks         TEXT    CHECK (pr_checks IS NULL OR pr_checks IN (
                      'passing', 'failing', 'running', 'none')),
  pr_head_sha       TEXT    CHECK (pr_head_sha IS NULL OR length(pr_head_sha) IN (40, 64)),
  pr_additions      INTEGER CHECK (pr_additions IS NULL OR pr_additions >= 0),
  pr_deletions      INTEGER CHECK (pr_deletions IS NULL OR pr_deletions >= 0),
  reviewer_agent_id TEXT,
  last_run_id       TEXT,
  updated_at        INTEGER NOT NULL
) STRICT;
CREATE INDEX task_development_worktree ON task_development (worktree_id) WHERE worktree_id IS NOT NULL;
CREATE INDEX task_development_branch ON task_development (repo_id, branch_name);
`,
};
