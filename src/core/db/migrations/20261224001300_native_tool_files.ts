import type { Migration } from './types';

export const nativeToolFiles: Migration = {
  id: '20261224001300_native_tool_files',
  sql: `
CREATE TABLE native_tool_files (
  step_id TEXT NOT NULL REFERENCES tool_calls(step_id) ON DELETE CASCADE,
  blob_id TEXT NOT NULL REFERENCES blobs(id) ON DELETE RESTRICT,
  PRIMARY KEY(step_id,blob_id)
) STRICT;
CREATE INDEX native_tool_files_blob ON native_tool_files(blob_id);

CREATE TRIGGER native_tool_files_active BEFORE INSERT ON native_tool_files
WHEN NOT EXISTS (SELECT 1 FROM tool_calls WHERE step_id=NEW.step_id AND status='running')
BEGIN
  SELECT RAISE(ABORT, 'native_tool_files requires a running call');
END;

CREATE TRIGGER native_tool_files_failed AFTER UPDATE OF status ON tool_calls
WHEN NEW.status IN ('failed','cancelled','denied','skipped','unknown')
BEGIN
  DELETE FROM native_tool_files WHERE step_id=NEW.step_id;
END;

CREATE TRIGGER native_tool_files_recount AFTER DELETE ON native_tool_files
BEGIN
  UPDATE agent_storage_usage SET recounted_at=NULL
  WHERE agent_id=(SELECT agent_id FROM tool_calls WHERE step_id=OLD.step_id);
END;

-- The call row is no longer visible when the foreign-key cascade deletes the association.
CREATE TRIGGER native_tool_files_cascade BEFORE DELETE ON tool_calls
WHEN EXISTS (SELECT 1 FROM native_tool_files WHERE step_id=OLD.step_id)
BEGIN
  UPDATE agent_storage_usage SET recounted_at=NULL WHERE agent_id=OLD.agent_id;
END;

-- Image and native results share the step's single private digest reference.
DROP TRIGGER tool_result_images_release;
CREATE TRIGGER tool_result_images_release AFTER DELETE ON tool_result_images
WHEN NOT EXISTS (SELECT 1 FROM tool_result_images WHERE step_id=OLD.step_id AND blob_id=OLD.blob_id)
 AND NOT EXISTS (SELECT 1 FROM native_tool_files WHERE step_id=OLD.step_id AND blob_id=OLD.blob_id)
 AND NOT EXISTS (SELECT 1 FROM tool_calls WHERE step_id=OLD.step_id AND
                 (args_blob=OLD.blob_id OR result_blob=OLD.blob_id))
BEGIN
  DELETE FROM blob_refs WHERE owner_kind='tool_result' AND owner_id=OLD.step_id AND blob_id=OLD.blob_id;
END;

CREATE TRIGGER native_tool_files_release AFTER DELETE ON native_tool_files
WHEN NOT EXISTS (SELECT 1 FROM tool_calls WHERE step_id=OLD.step_id AND
                 (args_blob=OLD.blob_id OR result_blob=OLD.blob_id))
 AND NOT EXISTS (SELECT 1 FROM tool_result_images WHERE step_id=OLD.step_id AND blob_id=OLD.blob_id)
BEGIN
  DELETE FROM blob_refs WHERE owner_kind='tool_result' AND owner_id=OLD.step_id AND blob_id=OLD.blob_id;
END;
`,
};
