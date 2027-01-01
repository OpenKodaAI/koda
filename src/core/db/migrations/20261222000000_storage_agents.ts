import type { Migration } from './types';

export const storageAgents: Migration = {
  id: '20261222000000_storage_agents',
  sql: `
CREATE TABLE agent_storage_usage (
  agent_id TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
  artifacts_bytes INTEGER NOT NULL DEFAULT 0 CHECK (artifacts_bytes >= 0),
  memory_bytes INTEGER NOT NULL DEFAULT 0 CHECK (memory_bytes >= 0),
  knowledge_bytes INTEGER NOT NULL DEFAULT 0 CHECK (knowledge_bytes >= 0),
  cache_bytes INTEGER NOT NULL DEFAULT 0 CHECK (cache_bytes >= 0),
  status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','near','full')),
  recounted_at INTEGER
) STRICT;
INSERT INTO agent_storage_usage(agent_id) SELECT id FROM agents;
CREATE TRIGGER agent_storage_new AFTER INSERT ON agents BEGIN
  INSERT INTO agent_storage_usage(agent_id) VALUES (new.id);
END;
CREATE TABLE agent_imports (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  job_id TEXT,
  staging_dir TEXT NOT NULL,
  manifest TEXT NOT NULL CHECK(json_valid(manifest)),
  review TEXT NOT NULL CHECK(json_valid(review)),
  state TEXT NOT NULL DEFAULT 'staged' CHECK (state IN ('staged','committed','discarded','expired')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at > created_at)
) STRICT;
CREATE INDEX ix_imports_client ON agent_imports(client_id,state,created_at,id);
CREATE INDEX ix_imports_job ON agent_imports(client_id,job_id,state,created_at,id);
CREATE INDEX ix_imports_expiry ON agent_imports(expires_at) WHERE state='staged';
`,
};
