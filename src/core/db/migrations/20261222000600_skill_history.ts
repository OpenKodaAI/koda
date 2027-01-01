import type { Migration } from './types';

export const skillHistory: Migration = {
  id: '20261222000600_skill_history',
  sql: `
ALTER TABLE agent_template_skills ADD COLUMN provenance TEXT
  CHECK(provenance IS NULL OR (json_valid(provenance) AND json_type(provenance)='object'));

CREATE TABLE skill_writes (
  run_id TEXT NOT NULL,
  call_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  input_hash TEXT NOT NULL CHECK(length(input_hash)=64),
  result TEXT NOT NULL CHECK(json_valid(result)),
  requested_at INTEGER NOT NULL,
  PRIMARY KEY(run_id,call_id)
) STRICT;
CREATE INDEX ix_skill_writes_agent ON skill_writes(agent_id,requested_at);

CREATE TABLE skill_external_edits (
  root TEXT NOT NULL,
  skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  dir TEXT NOT NULL,
  tree_hash TEXT NOT NULL CHECK(length(tree_hash)=64),
  version INTEGER NOT NULL CHECK(version>0),
  detected_at INTEGER NOT NULL,
  PRIMARY KEY(root,skill_id,dir)
) STRICT;
`,
};
