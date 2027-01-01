import type { Migration } from './types';

export const memoryInit: Migration = {
  id: '20261222000200_memory_init',
  sql: `
CREATE TABLE embedding_spaces (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('local','provider')),
  provider_id TEXT,
  model TEXT NOT NULL,
  model_revision TEXT NOT NULL,
  dimensions INTEGER NOT NULL CHECK(dimensions BETWEEN 128 AND 3072),
  recall_floor REAL NOT NULL CHECK(recall_floor BETWEEN -1 AND 1),
  vector_only_floor REAL NOT NULL CHECK(vector_only_floor BETWEEN recall_floor AND 1),
  normalized INTEGER NOT NULL DEFAULT 1 CHECK(normalized = 1),
  state TEXT NOT NULL CHECK(state IN ('building','active','retired')),
  paused_reason TEXT CHECK(paused_reason IN ('confirm','budget')),
  estimated_tokens INTEGER CHECK(estimated_tokens >= 0),
  estimated_cost_micro INTEGER CHECK(estimated_cost_micro >= 0),
  created_at INTEGER NOT NULL,
  activated_at INTEGER,
  retired_at INTEGER,
  CHECK((kind = 'provider') = (provider_id IS NOT NULL)),
  CHECK(paused_reason IS NULL OR state = 'building')
) STRICT;
CREATE UNIQUE INDEX ux_space_state ON embedding_spaces(state) WHERE state IN ('active','building');
CREATE TABLE memories (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  scope TEXT NOT NULL CHECK(scope IN ('agent','workspace')),
  agent_id TEXT REFERENCES agents(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('fact','preference','project','feedback')),
  title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 120),
  content TEXT NOT NULL CHECK(length(content) BETWEEN 1 AND 4000),
  source TEXT NOT NULL CHECK(source IN ('user','agent','import')),
  pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0,1)),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','pending','rejected')),
  content_hash TEXT NOT NULL CHECK(length(content_hash) = 64),
  tainted INTEGER NOT NULL DEFAULT 0 CHECK(tainted IN (0,1)),
  reviewed_at INTEGER,
  author_agent_id TEXT,
  run_id TEXT,
  session_id TEXT,
  conversation_id TEXT,
  message_id TEXT,
  approval_id TEXT,
  use_count INTEGER NOT NULL DEFAULT 0 CHECK(use_count >= 0),
  last_used_at INTEGER,
  consolidated_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK((scope = 'agent') = (agent_id IS NOT NULL)),
  CHECK(scope = 'agent' OR kind IN ('fact','preference'))
) STRICT;
CREATE INDEX ix_mem_agent ON memories(agent_id,status,pinned DESC,updated_at DESC);
CREATE INDEX ix_mem_ws ON memories(scope,status,pinned DESC,updated_at DESC);
CREATE UNIQUE INDEX ux_mem_hash ON memories(coalesce(agent_id,''),scope,content_hash)
  WHERE status IN ('active','pending');
CREATE INDEX ix_mem_hash_all ON memories(coalesce(agent_id,''),scope,content_hash);
CREATE TABLE memory_revisions (
  memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  rev INTEGER NOT NULL CHECK(rev > 0),
  title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 120),
  content TEXT NOT NULL CHECK(length(content) BETWEEN 1 AND 4000),
  kind TEXT NOT NULL CHECK(kind IN ('fact','preference','project','feedback')),
  changed_by TEXT NOT NULL CHECK(changed_by IN ('user','agent','consolidation')),
  run_id TEXT,
  at INTEGER NOT NULL,
  PRIMARY KEY(memory_id,rev)
) STRICT;

CREATE VIRTUAL TABLE memories_fts USING fts5(
  title, content, content='memories', content_rowid='seq', tokenize='unicode61 remove_diacritics 2', prefix='2 3'
);
CREATE TRIGGER memories_fts_insert AFTER INSERT ON memories BEGIN
  INSERT INTO memories_fts(rowid, title, content) VALUES (new.seq, new.title, new.content);
END;
CREATE TRIGGER memories_fts_delete AFTER DELETE ON memories BEGIN
  INSERT INTO memories_fts(memories_fts, rowid, title, content) VALUES ('delete', old.seq, old.title, old.content);
END;
CREATE TRIGGER memories_fts_update AFTER UPDATE OF seq, title, content ON memories BEGIN
  INSERT INTO memories_fts(memories_fts, rowid, title, content) VALUES ('delete', old.seq, old.title, old.content);
  INSERT INTO memories_fts(rowid, title, content) VALUES (new.seq, new.title, new.content);
END;
`,
};
