import type { Migration } from './types';

/**
 * The unified search index (L25 §2.1, L02 §5.5): `search_docs` (rowid-alias `INTEGER PRIMARY KEY`,
 * L02 §2.1), the external-content FTS5 table `search_fts` over `title, body, keywords`, the
 * trigram table `search_titles_tri` over `title`, and the triggers that keep both in step with
 * `search_docs`. All three are projections, rebuilt by `search.rebuild`.
 *
 * Omitted for later milestones (R98, L02 §5.4): none (no column references another table).
 */
export const searchInit: Migration = {
  id: '20261214000600_search_init',
  sql: `
CREATE TABLE search_docs (
  rowid      INTEGER PRIMARY KEY,
  kind       TEXT    NOT NULL,
  entity_id  TEXT    NOT NULL,
  parent_id  TEXT,
  title      TEXT    NOT NULL,
  body       TEXT    NOT NULL,
  keywords   TEXT    NOT NULL,
  updated_at INTEGER NOT NULL,
  hidden     INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
  UNIQUE (kind, entity_id)
) STRICT;
CREATE INDEX search_docs_kind_updated_at ON search_docs (kind, updated_at DESC);
CREATE INDEX search_docs_parent_id ON search_docs (parent_id);

CREATE VIRTUAL TABLE search_fts USING fts5(
  title, body, keywords,
  content = 'search_docs', content_rowid = 'rowid',
  tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3'
);

CREATE VIRTUAL TABLE search_titles_tri USING fts5(
  title,
  content = 'search_docs', content_rowid = 'rowid',
  tokenize = 'trigram'
);

CREATE TRIGGER search_docs_after_insert AFTER INSERT ON search_docs
BEGIN
  INSERT INTO search_fts (rowid, title, body, keywords)
    VALUES (NEW.rowid, NEW.title, NEW.body, NEW.keywords);
  INSERT INTO search_titles_tri (rowid, title) VALUES (NEW.rowid, NEW.title);
END;

CREATE TRIGGER search_docs_after_delete AFTER DELETE ON search_docs
BEGIN
  INSERT INTO search_fts (search_fts, rowid, title, body, keywords)
    VALUES ('delete', OLD.rowid, OLD.title, OLD.body, OLD.keywords);
  INSERT INTO search_titles_tri (search_titles_tri, rowid, title)
    VALUES ('delete', OLD.rowid, OLD.title);
END;

CREATE TRIGGER search_docs_after_update AFTER UPDATE OF title, body, keywords ON search_docs
BEGIN
  INSERT INTO search_fts (search_fts, rowid, title, body, keywords)
    VALUES ('delete', OLD.rowid, OLD.title, OLD.body, OLD.keywords);
  INSERT INTO search_fts (rowid, title, body, keywords)
    VALUES (NEW.rowid, NEW.title, NEW.body, NEW.keywords);
  INSERT INTO search_titles_tri (search_titles_tri, rowid, title)
    VALUES ('delete', OLD.rowid, OLD.title);
  INSERT INTO search_titles_tri (rowid, title) VALUES (NEW.rowid, NEW.title);
END;
`,
};
