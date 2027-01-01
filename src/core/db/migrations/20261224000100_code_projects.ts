import type { Migration } from './types';

export const codeProjects: Migration = {
  id: '20261224000100_code_projects',
  sql: `
CREATE TABLE git_profiles (
  id                     TEXT    NOT NULL PRIMARY KEY,
  label                  TEXT    NOT NULL,
  provider               TEXT    NOT NULL CHECK (provider IN ('github','gitlab','bitbucket','local')),
  integration_account_id TEXT,
  author_name            TEXT    NOT NULL,
  author_email           TEXT    NOT NULL,
  signing_kind           TEXT    NOT NULL DEFAULT 'none' CHECK (signing_kind IN ('none','ssh','gpg')),
  signing_key            TEXT,
  is_default             INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0,1)),
  created_at             INTEGER NOT NULL,
  updated_at             INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX git_profiles_label ON git_profiles (lower(label));
CREATE UNIQUE INDEX git_profiles_default ON git_profiles (is_default) WHERE is_default=1;

CREATE TABLE repos (
  id                     TEXT    NOT NULL PRIMARY KEY,
  host_id                TEXT,
  path                   TEXT    NOT NULL,
  name                   TEXT    NOT NULL,
  owner                  TEXT    NOT NULL,
  forge                  TEXT    NOT NULL DEFAULT 'local' CHECK (forge IN ('github','gitlab','bitbucket','local')),
  forge_base_url         TEXT,
  forge_project_id       TEXT,
  remote_name            TEXT    NOT NULL DEFAULT 'origin',
  object_format          TEXT    NOT NULL CHECK (object_format IN ('sha1','sha256')),
  default_branch         TEXT    NOT NULL,
  git_profile_id         TEXT    REFERENCES git_profiles (id) ON DELETE SET NULL,
  reviewer_agent_id      TEXT    REFERENCES agents (id) ON DELETE SET NULL,
  ci_agent_id            TEXT    REFERENCES agents (id) ON DELETE SET NULL,
  trust                  TEXT    NOT NULL DEFAULT 'untrusted' CHECK (trust IN ('trusted','untrusted')),
  trusted_at             INTEGER,
  git_config_hash        TEXT,
  setup_script_hash_ok   TEXT,
  archive_script_hash_ok TEXT,
  last_fetch_at          INTEGER,
  created_at             INTEGER NOT NULL,
  updated_at             INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX repos_path ON repos (IFNULL(host_id,''), path);
CREATE INDEX repos_forge ON repos (forge, forge_project_id);

CREATE TABLE worktrees (
  id                    TEXT    NOT NULL PRIMARY KEY,
  repo_id               TEXT    NOT NULL REFERENCES repos (id) ON DELETE CASCADE,
  name                  TEXT    NOT NULL CHECK (length(name) BETWEEN 1 AND 64
                          AND name GLOB '[a-z0-9]*' AND name NOT GLOB '*[^a-z0-9._-]*'),
  path                  TEXT    NOT NULL,
  branch                TEXT    NOT NULL,
  base_branch           TEXT    NOT NULL,
  base_sha              TEXT    CHECK (length(base_sha) IN (40,64) AND base_sha NOT GLOB '*[^a-fA-F0-9]*'),
  is_primary            INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0,1)),
  origin_kind           TEXT    NOT NULL DEFAULT 'ref'
                          CHECK (origin_kind IN ('ref','issue','pull','checkpoint','primary')),
  origin_issue_number   INTEGER CHECK (origin_issue_number > 0),
  origin_pull_number    INTEGER CHECK (origin_pull_number > 0),
  origin_pull_head      TEXT    CHECK (origin_pull_head IN ('same-repo','fork')),
  origin_checkpoint_ref TEXT,
  task_id               TEXT,
  state                 TEXT    NOT NULL DEFAULT 'creating'
                          CHECK (state IN ('creating','copying','setup','ready','archiving','removing','missing','failed')),
  setup_state           TEXT    NOT NULL DEFAULT 'none' CHECK (setup_state IN ('none','running','done','failed','skipped')),
  added                 INTEGER NOT NULL DEFAULT 0 CHECK (added>=0),
  removed               INTEGER NOT NULL DEFAULT 0 CHECK (removed>=0),
  status_cache          TEXT    NOT NULL DEFAULT 'idle' CHECK (status_cache IN ('working','needs-you','done','failed','idle')),
  archived_at           INTEGER,
  created_at            INTEGER NOT NULL,
  updated_at            INTEGER NOT NULL,
  UNIQUE (repo_id, name),
  CHECK ((origin_kind='pull')=(origin_pull_head IS NOT NULL)),
  CHECK ((origin_kind='primary')=is_primary)
) STRICT;
CREATE UNIQUE INDEX worktrees_primary ON worktrees (repo_id) WHERE is_primary=1;
CREATE INDEX worktrees_state ON worktrees (repo_id, state);
CREATE INDEX worktrees_task ON worktrees (task_id);
`,
};
