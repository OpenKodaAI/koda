import type { Db, WriteTx } from '../db';
import type { SearchSource, SearchDocKind, SearchDocument } from './ports';

/** Writes of `search_docs` (L25 §2.1); triggers keep `search_fts` and `search_titles_tri` in step. */

export const TITLE_MAX = 300;
export const BODY_MAX = 32_768;

/** Inserts or replaces the document of `(kind, entityId)` in `tx`. */
export function upsertDocument(
  tx: WriteTx,
  kind: SearchDocKind,
  entityId: string,
  doc: SearchDocument,
): void {
  tx.conn
    .prepare(
      `insert into search_docs (kind, entity_id, parent_id, title, body, keywords, updated_at, hidden)
       values (?, ?, ?, ?, ?, ?, ?, ?)
       on conflict (kind, entity_id) do update set
         parent_id = excluded.parent_id, title = excluded.title, body = excluded.body,
         keywords = excluded.keywords, updated_at = excluded.updated_at, hidden = excluded.hidden`,
    )
    .run(
      kind,
      entityId,
      doc.parentId,
      doc.title.slice(0, TITLE_MAX),
      doc.body.slice(0, BODY_MAX),
      doc.keywords.slice(0, BODY_MAX),
      doc.updatedAt,
      doc.hidden ? 1 : 0,
    );
}

export function currentDocument(db: Db, source: SearchSource, id: string) {
  const doc = source.document(id);
  if (!doc || doc.hidden) return false;
  return !!db.conn
    .prepare(
      'select 1 from search_docs where kind=? and entity_id=? and hidden=0 and parent_id is ? and title=? and body=? and keywords=? and updated_at=?',
    )
    .get(
      source.kind,
      id,
      doc.parentId,
      doc.title.slice(0, TITLE_MAX),
      doc.body.slice(0, BODY_MAX),
      doc.keywords.slice(0, BODY_MAX),
      doc.updatedAt,
    );
}

/** Removes the document and every document whose parent it is (L25 §2.1 "Removal"). */
export function removeDocument(tx: WriteTx, kind: SearchDocKind, entityId: string): void {
  tx.conn.prepare('delete from search_docs where kind = ? and entity_id = ?').run(kind, entityId);
  tx.conn.prepare('delete from search_docs where parent_id = ?').run(entityId);
}

export function indexedTimes(db: Db, kind: SearchDocKind, parentId: string) {
  const rows = db.conn
    .prepare('select entity_id, updated_at from search_docs where parent_id = ? and kind = ?')
    .raw()
    .all(parentId, kind) as [string, number][];
  return new Map(rows);
}

export const indexedTitle = (db: Db, kind: SearchDocKind, id: string) =>
  db.conn
    .prepare('select title from search_docs where kind = ? and entity_id = ?')
    .pluck()
    .get(kind, id) as string | undefined;

const CLEAR_ROWS = 20;
/** Removes some documents with their rows in both FTS tables; false when none was left. */
export function clearSome(tx: WriteTx): boolean {
  return (
    tx.conn
      .prepare('delete from search_docs where rowid in (select rowid from search_docs limit ?)')
      .run(CLEAR_ROWS).changes > 0
  );
}

/** Rebuilds both FTS tables from `search_docs` (FTS5 `rebuild`), then merges their segments. */
export function rebuildFts(tx: WriteTx): void {
  for (const table of ['search_fts', 'search_titles_tri']) {
    tx.conn.prepare(`insert into ${table} (${table}) values ('rebuild')`).run();
    tx.conn.prepare(`insert into ${table} (${table}) values ('optimize')`).run();
  }
}
