import type { Migration } from './types';

/**
 * The kind of a document becomes a word of both search indexes (L25 §2.1). A search asks for each
 * kind apart. Without the word in the index, SQLite reads every document that has the words, once
 * for each kind, only to drop those of another kind. Both tables are projections of `search_docs`,
 * filled again from it here.
 */
export const searchKind: Migration = {
  id: '20261229000200_search_kind',
  sql: `
DROP TRIGGER search_docs_after_insert;
DROP TRIGGER search_docs_after_delete;
DROP TRIGGER search_docs_after_update;
DROP TABLE search_fts;
DROP TABLE search_titles_tri;

CREATE VIRTUAL TABLE search_fts USING fts5(
  title, body, keywords, kind,
  content = 'search_docs', content_rowid = 'rowid',
  tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3'
);
CREATE VIRTUAL TABLE search_titles_tri USING fts5(
  title, kind,
  content = 'search_docs', content_rowid = 'rowid',
  tokenize = 'trigram remove_diacritics 1'
);

CREATE TRIGGER search_docs_after_insert AFTER INSERT ON search_docs
BEGIN
  INSERT INTO search_fts (rowid, title, body, keywords, kind)
    VALUES (NEW.rowid, NEW.title, NEW.body, NEW.keywords, NEW.kind);
  INSERT INTO search_titles_tri (rowid, title, kind) VALUES (NEW.rowid, NEW.title, NEW.kind);
END;

CREATE TRIGGER search_docs_after_delete AFTER DELETE ON search_docs
BEGIN
  INSERT INTO search_fts (search_fts, rowid, title, body, keywords, kind)
    VALUES ('delete', OLD.rowid, OLD.title, OLD.body, OLD.keywords, OLD.kind);
  INSERT INTO search_titles_tri (search_titles_tri, rowid, title, kind)
    VALUES ('delete', OLD.rowid, OLD.title, OLD.kind);
END;

CREATE TRIGGER search_docs_after_update AFTER UPDATE OF title, body, keywords, kind ON search_docs
BEGIN
  INSERT INTO search_fts (search_fts, rowid, title, body, keywords, kind)
    VALUES ('delete', OLD.rowid, OLD.title, OLD.body, OLD.keywords, OLD.kind);
  INSERT INTO search_fts (rowid, title, body, keywords, kind)
    VALUES (NEW.rowid, NEW.title, NEW.body, NEW.keywords, NEW.kind);
  INSERT INTO search_titles_tri (search_titles_tri, rowid, title, kind)
    VALUES ('delete', OLD.rowid, OLD.title, OLD.kind);
  INSERT INTO search_titles_tri (rowid, title, kind) VALUES (NEW.rowid, NEW.title, NEW.kind);
END;

INSERT INTO search_fts (search_fts) VALUES ('rebuild');
INSERT INTO search_titles_tri (search_titles_tri) VALUES ('rebuild');
`,
};
