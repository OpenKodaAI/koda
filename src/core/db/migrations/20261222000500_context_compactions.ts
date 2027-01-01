import type { Migration } from './types';

export const contextCompactions: Migration = {
  id: '20261222000500_context_compactions',
  sql: `
CREATE TABLE compactions (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  run_id TEXT REFERENCES runs(id) ON DELETE SET NULL,
  trigger TEXT NOT NULL CHECK(trigger IN ('auto','manual','window_change','overflow','inherited')),
  strategy TEXT NOT NULL CHECK(strategy IN ('native','prune','summary','truncate','runtime')),
  summariser_model_id TEXT,
  status TEXT NOT NULL DEFAULT 'running' CHECK(status IN ('running','applied','failed')),
  boundary_seq INTEGER CHECK(boundary_seq >= 0),
  tail_from_seq INTEGER CHECK(tail_from_seq >= 0),
  copied_from_id TEXT,
  tokens_before INTEGER NOT NULL CHECK(tokens_before >= 0),
  tokens_after INTEGER CHECK(tokens_after >= 0),
  focus TEXT CHECK(length(focus) <= 500),
  summary_blob TEXT REFERENCES blobs(id),
  native_item_blob TEXT REFERENCES blobs(id),
  native_provider TEXT,
  reinjected TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(reinjected)),
  tainted INTEGER NOT NULL DEFAULT 0 CHECK(tainted IN (0,1)),
  usage_event_id TEXT,
  error_code TEXT,
  created_at INTEGER NOT NULL,
  finished_at INTEGER,
  UNIQUE(id,session_id)
) STRICT;
CREATE INDEX ix_compactions_session ON compactions(session_id,created_at);
CREATE UNIQUE INDEX ux_compactions_boundary ON compactions(session_id,boundary_seq) WHERE status='applied';
CREATE TABLE context_prunes (
  session_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('tool_result','attachment','reasoning')),
  ref_id TEXT NOT NULL,
  compaction_id TEXT NOT NULL,
  tokens_freed INTEGER NOT NULL CHECK(tokens_freed >= 0),
  FOREIGN KEY(compaction_id,session_id) REFERENCES compactions(id,session_id) ON DELETE CASCADE,
  PRIMARY KEY(session_id,kind,ref_id)
) STRICT;
`,
};
