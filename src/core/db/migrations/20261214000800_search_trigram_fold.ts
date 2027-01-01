import type { Migration } from './types';

/**
 * Accent-folded trigram infix search (L25 §2.1, §5.1 rule 3): recreates `search_titles_tri` with
 * `tokenize = 'trigram remove_diacritics 1'` (SQLite ≥ 3.45), so "latorio" finds "Relatório" like
 * the `unicode61` table already does for whole words. The table is an external-content projection
 * of `search_docs.title`; `rebuild` repopulates it from there in the same transaction (titles
 * only, fast at any M1 size). The `search_docs` triggers address the table by name and keep
 * working unchanged.
 */
export const searchTrigramFold: Migration = {
  id: '20261214000800_search_trigram_fold',
  sql: `
DROP TABLE search_titles_tri;

CREATE VIRTUAL TABLE search_titles_tri USING fts5(
  title,
  content = 'search_docs', content_rowid = 'rowid',
  tokenize = 'trigram remove_diacritics 1'
);

INSERT INTO search_titles_tri (search_titles_tri) VALUES ('rebuild');
`,
};
