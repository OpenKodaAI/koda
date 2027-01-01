import type { Migration } from './types';

/**
 * Agent tables (L10 §2): `agents`, `agent_instruction_versions`, `agent_extra_dirs`,
 * `agent_activity` (projection), `agent_templates`, `agent_template_skills`, `agent_drafts`,
 * `onboarding_created_agents` and `agent_tombstones`. The mascot CHECK lists equal the contract's
 * `MASCOT_SHAPES`, `MASCOT_HUES` and `MASCOT_ACCESSORIES` (a test keeps them equal). They are
 * written out in the SQL, not interpolated, so editing a shared constant can never change this
 * migration's checksum.
 *
 * The row MAC arrives in M3 (R98 c): `perm_mac` defaults to `'unsigned'` (L10 §2 declares that
 * default) and every row written in M1 keeps it.
 *
 * Omitted for later milestones (R98, L02 §5.4):
 * - `agent_imports` (whole table, L10 §2) — M4, with agent export/import.
 * - `agent_storage_usage` (whole table, owner L02 §5.12) — M4.
 * No `agents` column references a later table: `provider_id`, `credential_id` and
 * `browser_profile` are plain ids without a declared foreign key (L10 §2).
 *
 * `agent_template_skills` has no key in L10 §2; `(template_id, name)` is its primary key here.
 */
export const agentsInit: Migration = {
  id: '20261214000400_agents_init',
  sql: `
CREATE TABLE agents (
  id                      TEXT    NOT NULL PRIMARY KEY,
  name                    TEXT    NOT NULL,
  name_key                TEXT    NOT NULL,
  role                    TEXT    NOT NULL,
  description             TEXT    NOT NULL DEFAULT '',
  mascot_seed             TEXT    NOT NULL,
  mascot_shape            TEXT    NOT NULL CHECK (mascot_shape IN ('circle', 'square', 'diamond', 'cloud', 'drop', 'capsule', 'star', 'bean')),
  mascot_hue              TEXT    NOT NULL CHECK (mascot_hue IN ('coral', 'tangerine', 'honey', 'moss', 'mint', 'lagoon', 'sky', 'iris', 'orchid', 'cocoa', 'fog')),
  mascot_accessory        TEXT    NOT NULL DEFAULT 'none' CHECK (mascot_accessory IN ('none', 'cap', 'tophat', 'beanie', 'crown', 'glasses', 'sunglasses', 'monocle', 'earring', 'cigar', 'bowtie', 'scarf', 'headphones', 'tuft', 'moustache')),
  provider_id             TEXT,
  model_id                TEXT,
  effort                  TEXT    NOT NULL DEFAULT 'medium',
  fallback_provider_id    TEXT,
  fallback_model_id       TEXT,
  fallback_allow_crossing INTEGER NOT NULL DEFAULT 0 CHECK (fallback_allow_crossing IN (0, 1)),
  credential_id           TEXT,
  temperature             REAL    CHECK (temperature IS NULL OR temperature BETWEEN 0.0 AND 2.0),
  max_output_tokens       INTEGER CHECK (max_output_tokens IS NULL OR max_output_tokens >= 256),
  compact_policy          TEXT    NOT NULL DEFAULT 'auto' CHECK (compact_policy IN ('auto', 'off')),
  instructions_version    INTEGER NOT NULL DEFAULT 1,
  memory_enabled          INTEGER NOT NULL DEFAULT 1 CHECK (memory_enabled IN (0, 1)),
  external_memory         TEXT    NOT NULL DEFAULT 'off'
                            CHECK (external_memory IN ('off', 'pinned', 'pinned-and-recall')),
  external_knowledge      INTEGER NOT NULL DEFAULT 0 CHECK (external_knowledge IN (0, 1)),
  external_runtime_acks   TEXT    NOT NULL DEFAULT '[]' CHECK (json_valid(external_runtime_acks)),
  knowledge_auto_inject   INTEGER NOT NULL DEFAULT 1 CHECK (knowledge_auto_inject IN (0, 1)),
  perm_mode               TEXT    NOT NULL DEFAULT 'ask'
                            CHECK (perm_mode IN ('ask', 'auto-edit', 'full-access', 'plan')),
  perm_send               INTEGER NOT NULL DEFAULT 0 CHECK (perm_send IN (0, 1)),
  perm_spend              INTEGER NOT NULL DEFAULT 0 CHECK (perm_spend IN (0, 1)),
  perm_delete             INTEGER NOT NULL DEFAULT 0 CHECK (perm_delete IN (0, 1)),
  perm_publish            INTEGER NOT NULL DEFAULT 0 CHECK (perm_publish IN (0, 1)),
  perm_audience           TEXT    NOT NULL DEFAULT 'only-me',
  perm_mac                TEXT    NOT NULL DEFAULT 'unsigned',
  browser_profile         TEXT    NOT NULL DEFAULT 'own',
  output_dir              TEXT    NOT NULL,
  restrict_to_output_dir  INTEGER NOT NULL DEFAULT 1 CHECK (restrict_to_output_dir IN (0, 1)),
  storage_limit_bytes     INTEGER DEFAULT 5368709120
                            CHECK (storage_limit_bytes IS NULL
                                   OR storage_limit_bytes BETWEEN 104857600 AND 1099511627776),
  cache_cleared_at        INTEGER,
  task_limit              INTEGER NOT NULL DEFAULT 2 CHECK (task_limit BETWEEN 1 AND 8),
  max_steps_per_run       INTEGER NOT NULL DEFAULT 60 CHECK (max_steps_per_run BETWEEN 5 AND 500),
  max_run_minutes         INTEGER NOT NULL DEFAULT 30 CHECK (max_run_minutes BETWEEN 1 AND 240),
  state                   TEXT    NOT NULL DEFAULT 'active'
                            CHECK (state IN ('active', 'paused', 'archived', 'deleting')),
  state_before_archive    TEXT    CHECK (state_before_archive IS NULL
                                         OR state_before_archive IN ('active', 'paused')),
  origin                  TEXT    NOT NULL DEFAULT 'created'
                            CHECK (origin IN ('created', 'duplicated', 'template', 'starter', 'imported')),
  origin_ref              TEXT,
  sort_key                INTEGER NOT NULL,
  rev                     INTEGER NOT NULL DEFAULT 1,
  created_at              INTEGER NOT NULL,
  updated_at              INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX ux_agents_name_key ON agents (name_key) WHERE state != 'deleting';
CREATE INDEX ix_agents_state_sort ON agents (state, sort_key);

CREATE TABLE agent_instruction_versions (
  agent_id   TEXT    NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  version    INTEGER NOT NULL,
  text       TEXT    NOT NULL,
  author     TEXT    NOT NULL CHECK (author IN ('user', 'import', 'template')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (agent_id, version)
) STRICT;

CREATE TABLE agent_extra_dirs (
  agent_id TEXT    NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  path     TEXT    NOT NULL,
  access   TEXT    NOT NULL CHECK (access IN ('read', 'write')),
  added_at INTEGER NOT NULL,
  PRIMARY KEY (agent_id, path)
) STRICT;

CREATE TABLE agent_activity (
  id       TEXT    NOT NULL PRIMARY KEY,
  agent_id TEXT    NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  at       INTEGER NOT NULL,
  kind     TEXT    NOT NULL CHECK (kind IN ('message', 'task', 'routine', 'memory', 'error', 'tool')),
  key      TEXT    NOT NULL,
  params   TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(params)),
  ref_type TEXT,
  ref_id   TEXT
) STRICT;
CREATE INDEX agent_activity_agent_at ON agent_activity (agent_id, at DESC);

CREATE TABLE agent_templates (
  id               TEXT    NOT NULL PRIMARY KEY,
  name             TEXT    NOT NULL,
  name_key         TEXT    NOT NULL,
  role             TEXT    NOT NULL,
  description      TEXT    NOT NULL DEFAULT '',
  mascot_seed      TEXT    NOT NULL,
  mascot_shape     TEXT    NOT NULL CHECK (mascot_shape IN ('circle', 'square', 'diamond', 'cloud', 'drop', 'capsule', 'star', 'bean')),
  mascot_hue       TEXT    NOT NULL CHECK (mascot_hue IN ('coral', 'tangerine', 'honey', 'moss', 'mint', 'lagoon', 'sky', 'iris', 'orchid', 'cocoa', 'fog')),
  mascot_accessory TEXT    NOT NULL DEFAULT 'none' CHECK (mascot_accessory IN ('none', 'cap', 'tophat', 'beanie', 'crown', 'glasses', 'sunglasses', 'monocle', 'earring', 'cigar', 'bowtie', 'scarf', 'headphones', 'tuft', 'moustache')),
  provider_id      TEXT,
  model_id         TEXT,
  effort           TEXT    NOT NULL DEFAULT 'medium',
  instructions     TEXT    NOT NULL,
  tools            TEXT    NOT NULL DEFAULT '[]' CHECK (json_valid(tools)),
  library_skills   TEXT    NOT NULL DEFAULT '[]' CHECK (json_valid(library_skills)),
  saved_at         INTEGER NOT NULL,
  deleted_at       INTEGER
) STRICT;
CREATE UNIQUE INDEX ux_agent_templates_name_key ON agent_templates (name_key) WHERE deleted_at IS NULL;

CREATE TABLE agent_template_skills (
  template_id  TEXT NOT NULL REFERENCES agent_templates (id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  title        TEXT NOT NULL,
  description  TEXT NOT NULL DEFAULT '',
  instructions TEXT NOT NULL,
  files        TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(files)),
  tools        TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tools)),
  PRIMARY KEY (template_id, name)
) STRICT;

CREATE TABLE agent_drafts (
  id         TEXT    NOT NULL PRIMARY KEY,
  client_id  TEXT    NOT NULL,
  step       TEXT    NOT NULL,
  form       TEXT    NOT NULL CHECK (json_valid(form)),
  updated_at INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX ux_agent_drafts_client ON agent_drafts (client_id);

CREATE TABLE onboarding_created_agents (
  onboarding_run TEXT NOT NULL,
  starter_id     TEXT NOT NULL,
  agent_id       TEXT NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  PRIMARY KEY (onboarding_run, starter_id)
) STRICT;

CREATE TABLE agent_tombstones (
  id         TEXT    NOT NULL PRIMARY KEY,
  name       TEXT    NOT NULL,
  mascot     TEXT    NOT NULL CHECK (json_valid(mascot)),
  deleted_at INTEGER NOT NULL
) STRICT;
`,
};
