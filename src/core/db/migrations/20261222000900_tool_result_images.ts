import type { Migration } from './types';

export const toolResultImages: Migration = {
  id: '20261222000900_tool_result_images',
  sql: `
CREATE TABLE tool_result_images (
  step_id TEXT NOT NULL REFERENCES tool_calls(step_id) ON DELETE CASCADE,
  ord INTEGER NOT NULL DEFAULT 0 CHECK(ord BETWEEN 0 AND 4),
  blob_id TEXT NOT NULL REFERENCES blobs(id),
  PRIMARY KEY(step_id,ord)
) STRICT;
CREATE INDEX tool_result_images_blob ON tool_result_images(blob_id);

CREATE TRIGGER tool_result_images_release AFTER DELETE ON tool_result_images
WHEN NOT EXISTS (SELECT 1 FROM tool_result_images WHERE step_id=OLD.step_id AND blob_id=OLD.blob_id)
  AND NOT EXISTS (SELECT 1 FROM tool_calls WHERE step_id=OLD.step_id
                   AND (args_blob=OLD.blob_id OR result_blob=OLD.blob_id))
BEGIN
  DELETE FROM blob_refs
  WHERE owner_kind='tool_result' AND owner_id=OLD.step_id AND blob_id=OLD.blob_id;
END;
`,
};
