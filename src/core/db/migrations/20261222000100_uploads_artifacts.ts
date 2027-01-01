import type { Migration } from './types';

export const uploadsArtifacts: Migration = {
  id: '20261222000100_uploads_artifacts',
  sql: `
CREATE TABLE blob_derivatives (
  source_blob_id TEXT NOT NULL REFERENCES blobs(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('model-image','display-image','thumbnail','pdf-text','transcript','waveform','page-inline')),
  params TEXT NOT NULL,
  blob_id TEXT NOT NULL REFERENCES blobs(id) ON DELETE CASCADE,
  meta TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(meta)),
  PRIMARY KEY(source_blob_id,kind,params)
) STRICT;
CREATE INDEX ix_derivatives_blob ON blob_derivatives(blob_id);
CREATE TABLE uploads_pending (
  id TEXT PRIMARY KEY,
  principal TEXT NOT NULL,
  name TEXT NOT NULL,
  declared_size INTEGER NOT NULL CHECK(declared_size >= 0),
  declared_hash TEXT CHECK(length(declared_hash) = 64),
  received_bytes INTEGER NOT NULL DEFAULT 0 CHECK(received_bytes BETWEEN 0 AND declared_size),
  temp_path TEXT,
  blob_id TEXT REFERENCES blobs(id),
  width INTEGER CHECK(width >= 0),
  height INTEGER CHECK(height >= 0),
  duration_ms INTEGER CHECK(duration_ms >= 0),
  page_count INTEGER CHECK(page_count >= 0),
  flags TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(flags)),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  CHECK(blob_id IS NULL OR received_bytes = declared_size)
) STRICT;
CREATE INDEX ix_upload_expiry ON uploads_pending(expires_at);
CREATE INDEX ix_upload_owner ON uploads_pending(principal,blob_id);
CREATE TABLE message_attachments (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  ord INTEGER NOT NULL CHECK(ord BETWEEN 0 AND 9),
  blob_id TEXT NOT NULL REFERENCES blobs(id),
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK(size_bytes >= 0),
  width INTEGER CHECK(width >= 0),
  height INTEGER CHECK(height >= 0),
  duration_ms INTEGER CHECK(duration_ms >= 0),
  page_count INTEGER CHECK(page_count >= 0),
  flags TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(flags)),
  PRIMARY KEY(message_id,ord)
) STRICT;
CREATE INDEX ix_attachment_blob ON message_attachments(blob_id);
CREATE TABLE artifacts (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  path TEXT NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('sheet','pdf','image','document','markdown','slides','code','page','chart')),
  kind TEXT NOT NULL CHECK(kind IN ('document','page','code','image','sheet','slides')),
  source TEXT NOT NULL CHECK(source IN ('plain','microsoft','google')),
  extension TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  size_bytes INTEGER NOT NULL CHECK(size_bytes >= 0),
  content_hash TEXT NOT NULL CHECK(length(content_hash) = 64),
  file_key TEXT,
  mtime_ms INTEGER NOT NULL,
  current_version INTEGER NOT NULL DEFAULT 1 CHECK(current_version > 0),
  origin_kind TEXT CHECK(origin_kind IN ('conversation','task')),
  origin_id TEXT,
  origin_label TEXT,
  run_id TEXT,
  transparent INTEGER CHECK(transparent IN (0,1)),
  state TEXT NOT NULL DEFAULT 'present' CHECK(state IN ('present','missing','deleted')),
  state_changed_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX ux_artifact_path ON artifacts(path) WHERE state='present';
CREATE INDEX ix_artifacts_agent ON artifacts(agent_id,state,updated_at DESC);
CREATE INDEX ix_artifacts_key ON artifacts(file_key);
CREATE INDEX ix_artifacts_hash ON artifacts(content_hash);
CREATE TABLE artifact_versions (
  artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK(version > 0),
  blob_id TEXT REFERENCES blobs(id),
  size_bytes INTEGER NOT NULL CHECK(size_bytes >= 0),
  content_hash TEXT NOT NULL CHECK(length(content_hash) = 64),
  author TEXT NOT NULL CHECK(author IN ('agent','external','user')),
  run_id TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(artifact_id,version)
) STRICT;
CREATE INDEX ix_versions_blob ON artifact_versions(blob_id);
`,
};
