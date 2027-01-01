import type { Migration } from './types';

export const artifactUntracked: Migration = {
  id: '20261222000800_artifact_untracked',
  sql: `
CREATE TABLE artifact_untracked (
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  path_hash TEXT NOT NULL CHECK(length(path_hash)=64 AND path_hash NOT GLOB '*[^a-f0-9]*'),
  fingerprint TEXT NOT NULL CHECK(length(fingerprint)=64 AND fingerprint NOT GLOB '*[^a-f0-9]*'),
  PRIMARY KEY(agent_id,path_hash)
) STRICT;
`,
};
