import type { Migration } from './types';

/**
 * A project can be a folder without Git (L20 §2.1, ADR 0212). `git` is what the folder said at the
 * last look. Without Git the columns of a repository hold `HEAD`, `sha1` and `local`, and nobody
 * reads them.
 */
export const codePlainFolders: Migration = {
  id: '20270102000300_code_plain_folders',
  sql: `
ALTER TABLE repos ADD COLUMN git INTEGER NOT NULL DEFAULT 1 CHECK (git IN (0,1));
`,
};
