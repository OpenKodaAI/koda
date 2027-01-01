import type { Db, WriteTx } from '../db';

/**
 * `catalogue_snapshots` (L04 §2.4): at most two rows, the bundled one and the last good remote.
 * A remote body is inserted with `active = 0` and flipped in its own transaction after it was
 * validated (L04 §6 "Crash during catalogue refresh"); a row left inactive by a crash is removed
 * at the next boot.
 */

export interface StoredSnapshot {
  id: number;
  source: 'bundled' | 'remote';
  etag: string | null;
  fetchedAt: number;
  sha256: string;
  body: Buffer;
}

interface Row {
  id: number;
  source: 'bundled' | 'remote';
  etag: string | null;
  fetched_at: number;
  sha256: string;
  body: Buffer;
}

const toStored = (row: Row): StoredSnapshot => ({
  id: row.id,
  source: row.source,
  etag: row.etag,
  fetchedAt: row.fetched_at,
  sha256: row.sha256,
  body: row.body,
});

export interface SnapshotStore {
  active(source: 'bundled' | 'remote'): StoredSnapshot | undefined;
  /** Replaces the bundled row when its content changed (an app update). */
  putBundled(tx: WriteTx, snapshot: { sha256: string; body: Buffer; at: number }): void;
  /** Inserts a validated remote body, inactive; returns its id. */
  insertRemote(
    tx: WriteTx,
    snapshot: { sha256: string; body: Buffer; etag: string | null; at: number },
  ): number;
  /** Makes `id` the active remote row and deletes every other remote row. */
  activateRemote(tx: WriteTx, id: number): void;
  /** Records that the active remote row is still current (`304` or the same body). */
  touchRemote(tx: WriteTx, id: number, etag: string | null, at: number): void;
  /** Removes rows a crash left inactive, and a remote row that no longer parses. */
  removeRemote(tx: WriteTx, which: 'inactive' | 'all'): void;
}

export function createSnapshotStore(db: Db): SnapshotStore {
  const select = db.conn.prepare<[string], Row>(
    `SELECT id, source, etag, fetched_at, sha256, body FROM catalogue_snapshots
     WHERE source = ? AND active = 1 ORDER BY id DESC LIMIT 1`,
  );
  return {
    active(source) {
      const row = select.get(source);
      return row ? toStored(row) : undefined;
    },
    putBundled(tx, { sha256, body, at }) {
      const current = select.get('bundled');
      if (current?.sha256 === sha256) return;
      tx.conn.prepare("DELETE FROM catalogue_snapshots WHERE source = 'bundled'").run();
      tx.conn
        .prepare(
          `INSERT INTO catalogue_snapshots (source, etag, fetched_at, sha256, body, active)
           VALUES ('bundled', NULL, ?, ?, ?, 1)`,
        )
        .run(at, sha256, body);
    },
    insertRemote(tx, { sha256, body, etag, at }) {
      const info = tx.conn
        .prepare(
          `INSERT INTO catalogue_snapshots (source, etag, fetched_at, sha256, body, active)
           VALUES ('remote', ?, ?, ?, ?, 0)`,
        )
        .run(etag, at, sha256, body);
      return Number(info.lastInsertRowid);
    },
    activateRemote(tx, id) {
      tx.conn
        .prepare("DELETE FROM catalogue_snapshots WHERE source = 'remote' AND id <> ?")
        .run(id);
      tx.conn.prepare('UPDATE catalogue_snapshots SET active = 1 WHERE id = ?').run(id);
    },
    touchRemote(tx, id, etag, at) {
      tx.conn
        .prepare(
          'UPDATE catalogue_snapshots SET etag = COALESCE(?, etag), fetched_at = ? WHERE id = ?',
        )
        .run(etag, at, id);
    },
    removeRemote(tx, which) {
      const sql =
        which === 'all'
          ? "DELETE FROM catalogue_snapshots WHERE source = 'remote'"
          : "DELETE FROM catalogue_snapshots WHERE source = 'remote' AND active = 0";
      tx.conn.prepare(sql).run();
    },
  };
}
