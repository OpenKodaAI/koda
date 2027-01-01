import type { Migration } from './types';

/**
 * The content-addressed blob store's rows (L02 §2.2, mechanics §5.6, states §4.1): `blobs` and
 * `blob_refs`. Reference counting is derived from `blob_refs`; two triggers keep
 * `blobs.zero_ref_since` (set when the last ref is deleted, cleared when one is inserted).
 *
 * The delete trigger stamps `zero_ref_since` with SQLite's wall clock (`unixepoch('subsec')`), not
 * the kernel clock: a trigger cannot reach the injected `Clock`. Tests that age a blob past the
 * 24 h GC grace set the column directly.
 *
 * Omitted for later milestones (R98, L02 §5.4): none.
 */
export const dbBlobs: Migration = {
  id: '20261214000100_db_blobs',
  sql: `
CREATE TABLE blobs (
  id             TEXT    NOT NULL PRIMARY KEY,
  size_bytes     INTEGER NOT NULL CHECK (size_bytes >= 0),
  mime           TEXT    NOT NULL,
  zero_ref_since INTEGER,
  status         TEXT    NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'corrupt', 'missing')),
  verified_at    INTEGER,
  created_at     INTEGER NOT NULL
) STRICT;
CREATE INDEX blobs_zero_ref_since ON blobs (zero_ref_since) WHERE zero_ref_since IS NOT NULL;

CREATE TABLE blob_refs (
  blob_id    TEXT    NOT NULL REFERENCES blobs (id) ON DELETE RESTRICT,
  owner_kind TEXT    NOT NULL,
  owner_id   TEXT    NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (blob_id, owner_kind, owner_id)
) STRICT;
CREATE INDEX blob_refs_owner ON blob_refs (owner_kind, owner_id);

CREATE TRIGGER blob_refs_after_insert AFTER INSERT ON blob_refs
BEGIN
  UPDATE blobs SET zero_ref_since = NULL WHERE id = NEW.blob_id AND zero_ref_since IS NOT NULL;
END;

CREATE TRIGGER blob_refs_after_delete AFTER DELETE ON blob_refs
WHEN NOT EXISTS (SELECT 1 FROM blob_refs WHERE blob_id = OLD.blob_id)
BEGIN
  UPDATE blobs SET zero_ref_since = CAST(unixepoch('subsec') * 1000 AS INTEGER)
  WHERE id = OLD.blob_id;
END;
`,
};
