import type { Migration } from './types';

export const knowledgeSync: Migration = {
  id: '20261222000400_knowledge_sync',
  sql: `
CREATE TABLE sync_jobs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('forge','knowledge','integration-events','task-sync','host-log','host-autonomy','catalogue')),
  target_id TEXT,
  state TEXT NOT NULL DEFAULT 'idle' CHECK(state IN ('idle','running','failing')),
  last_started_at INTEGER,
  last_success_at INTEGER,
  last_error TEXT,
  network_error INTEGER NOT NULL DEFAULT 0 CHECK(network_error IN (0,1)),
  next_due_at INTEGER
) STRICT;
CREATE TABLE knowledge_items (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('file','link','folder','repo')),
  origin TEXT NOT NULL CHECK(origin IN ('upload','url','local-folder','git','connector')),
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 200),
  location TEXT NOT NULL,
  source_brand TEXT,
  source_account_id TEXT,
  source_selection TEXT CHECK(json_valid(source_selection)),
  blob_id TEXT REFERENCES blobs(id),
  size_bytes INTEGER CHECK(size_bytes >= 0),
  doc_count INTEGER NOT NULL DEFAULT 0 CHECK(doc_count >= 0),
  status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','indexing','indexed','syncing','failed','paused','deleting')),
  stage TEXT CHECK(stage IN ('fetching','converting','chunking','embedding')),
  progress REAL CHECK(progress BETWEEN 0 AND 1),
  error_code TEXT,
  warning_codes TEXT CHECK(json_valid(warning_codes)),
  skipped_count INTEGER NOT NULL DEFAULT 0 CHECK(skipped_count >= 0),
  force_taint INTEGER NOT NULL DEFAULT 0 CHECK(force_taint IN (0,1)),
  paused_reason TEXT CHECK(paused_reason IN ('confirm','budget')),
  estimated_tokens INTEGER CHECK(estimated_tokens >= 0),
  estimated_cost_micro INTEGER CHECK(estimated_cost_micro >= 0),
  read_images TEXT NOT NULL DEFAULT 'off' CHECK(read_images IN ('off','local','model')),
  ocr_model_id TEXT,
  transcribe_media INTEGER NOT NULL DEFAULT 0 CHECK(transcribe_media IN (0,1)),
  host_copy INTEGER NOT NULL DEFAULT 0 CHECK(host_copy IN (0,1)),
  etag TEXT,
  last_modified TEXT,
  sync_cursor TEXT,
  last_synced_at INTEGER,
  next_sync_at INTEGER,
  added_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(id,agent_id)
) STRICT;
CREATE INDEX ix_knowledge_agent ON knowledge_items(agent_id,added_at);
CREATE INDEX ix_knowledge_due ON knowledge_items(status,next_sync_at);
CREATE TABLE knowledge_docs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id TEXT NOT NULL REFERENCES knowledge_items(id) ON DELETE CASCADE,
  external_id TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT,
  mime TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK(size_bytes >= 0),
  mtime INTEGER,
  content_hash TEXT NOT NULL,
  markdown_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('indexed','skipped','failed')),
  skip_reason TEXT,
  tainted INTEGER NOT NULL DEFAULT 0 CHECK(tainted IN (0,1)),
  UNIQUE(item_id,external_id),
  UNIQUE(id,item_id)
) STRICT;
CREATE INDEX ix_docs_tainted ON knowledge_docs(item_id) WHERE tainted=1;
CREATE TABLE knowledge_chunks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id INTEGER NOT NULL,
  item_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  ord INTEGER NOT NULL CHECK(ord >= 0),
  heading_path TEXT NOT NULL,
  text TEXT NOT NULL,
  tokens INTEGER NOT NULL CHECK(tokens >= 0),
  chunk_hash TEXT NOT NULL,
  FOREIGN KEY(doc_id,item_id) REFERENCES knowledge_docs(id,item_id) ON DELETE CASCADE,
  FOREIGN KEY(item_id,agent_id) REFERENCES knowledge_items(id,agent_id) ON DELETE CASCADE,
  UNIQUE(doc_id,ord)
) STRICT;
CREATE INDEX ix_chunks_hash ON knowledge_chunks(chunk_hash);
CREATE INDEX ix_chunks_agent ON knowledge_chunks(agent_id,item_id);
CREATE TABLE embedding_cache (
  space_id TEXT NOT NULL REFERENCES embedding_spaces(id) ON DELETE CASCADE,
  text_hash TEXT NOT NULL,
  vector BLOB NOT NULL,
  last_used_at INTEGER NOT NULL,
  PRIMARY KEY(space_id,text_hash)
) STRICT;
CREATE INDEX ix_embeddings_used ON embedding_cache(last_used_at);

CREATE VIRTUAL TABLE knowledge_chunks_fts USING fts5(
  heading_path, text, content='knowledge_chunks', content_rowid='id', tokenize='unicode61 remove_diacritics 2', prefix='2 3'
);
CREATE TRIGGER knowledge_chunks_fts_insert AFTER INSERT ON knowledge_chunks BEGIN
  INSERT INTO knowledge_chunks_fts(rowid, heading_path, text) VALUES (new.id, new.heading_path, new.text);
END;
CREATE TRIGGER knowledge_chunks_fts_delete AFTER DELETE ON knowledge_chunks BEGIN
  INSERT INTO knowledge_chunks_fts(knowledge_chunks_fts, rowid, heading_path, text) VALUES ('delete', old.id, old.heading_path, old.text);
END;
CREATE TRIGGER knowledge_chunks_fts_update AFTER UPDATE OF id, heading_path, text ON knowledge_chunks BEGIN
  INSERT INTO knowledge_chunks_fts(knowledge_chunks_fts, rowid, heading_path, text) VALUES ('delete', old.id, old.heading_path, old.text);
  INSERT INTO knowledge_chunks_fts(rowid, heading_path, text) VALUES (new.id, new.heading_path, new.text);
END;
`,
};
