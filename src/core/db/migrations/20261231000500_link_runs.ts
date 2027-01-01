import type { Migration } from './types';

/**
 * The runs and sessions that a host keeps for its desktop, and the files a desktop still has to
 * fetch (L24b §4.6, §5.16).
 *
 * `link_runs.run_seq` is the one order in which a desktop learns of the runs there. The bundle
 * stays with its run, so the run goes on after a restart of the host. A row outlives its run: a
 * number that was given once is never given again, and a start that is repeated finds its answer.
 *
 * `blobs` holds only bytes that are here, and an attachment needs its blob. So a file of a mirrored
 * message waits in `mirror_blobs` until somebody looks at it.
 */
export const linkRuns: Migration = {
  id: '20261231000500_link_runs',
  sql: `
CREATE TABLE link_runs (
  run_seq         INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id          TEXT    NOT NULL UNIQUE,
  session_id      TEXT    NOT NULL,
  kind            TEXT    NOT NULL CHECK (kind IN ('root', 'sub', 'worker', 'autonomous')),
  bundle_json     TEXT    CHECK (bundle_json IS NULL OR json_type(bundle_json) = 'object'),
  bundle_sha256   TEXT    CHECK (bundle_sha256 IS NULL OR length(bundle_sha256) = 64),
  -- The models that the host can reach, in the order of the bundle.
  models_json     TEXT    CHECK (models_json IS NULL OR json_type(models_json) = 'array'),
  install_id      TEXT,
  occurrence_key  TEXT,
  created_at      INTEGER NOT NULL,
  CHECK ((bundle_json IS NULL) = (models_json IS NULL)),
  CHECK (install_id IS NULL OR kind = 'autonomous')
) STRICT;
CREATE INDEX link_runs_session ON link_runs (session_id);

CREATE TABLE link_sessions (
  session_id TEXT    NOT NULL PRIMARY KEY REFERENCES sessions (id) ON DELETE CASCADE,
  acked_seq  INTEGER NOT NULL DEFAULT 0 CHECK (acked_seq >= 0),
  closed_at  INTEGER,
  -- The desktop asked for the end of the session's rows, not only of its use.
  delete_it  INTEGER NOT NULL DEFAULT 0 CHECK (delete_it IN (0, 1)),
  CHECK (delete_it = 0 OR closed_at IS NOT NULL)
) STRICT;

CREATE TABLE mirror_blobs (
  message_id TEXT    NOT NULL REFERENCES messages (id) ON DELETE CASCADE,
  blob_id    TEXT    NOT NULL CHECK (length(blob_id) = 68),
  -- Of an attachment. An image inside the message has neither.
  ord        INTEGER CHECK (ord IS NULL OR ord BETWEEN 0 AND 9),
  file_json  TEXT    CHECK (file_json IS NULL OR json_type(file_json) = 'object'),
  CHECK ((ord IS NULL) = (file_json IS NULL))
) STRICT;
CREATE UNIQUE INDEX mirror_blobs_file ON mirror_blobs (message_id, ord) WHERE ord IS NOT NULL;
CREATE UNIQUE INDEX mirror_blobs_block ON mirror_blobs (message_id, blob_id) WHERE ord IS NULL;
CREATE INDEX mirror_blobs_blob ON mirror_blobs (blob_id);
`,
};
