import type { Migration } from './types';

export const artifactOrigins: Migration = {
  id: '20261222000700_artifact_origins',
  sql: `
ALTER TABLE artifacts ADD COLUMN registered_root TEXT;
ALTER TABLE artifacts ADD COLUMN registered_root_key TEXT;
ALTER TABLE artifacts ADD COLUMN registered_proof TEXT;
ALTER TABLE artifacts ADD COLUMN search_text TEXT NOT NULL DEFAULT '';
ALTER TABLE artifacts ADD COLUMN pending_version_until INTEGER;
ALTER TABLE artifacts ADD COLUMN host_id TEXT;
ALTER TABLE artifacts ADD COLUMN mirror_session_id TEXT;
ALTER TABLE artifact_versions ADD COLUMN remote_blob_id TEXT;
`,
};
