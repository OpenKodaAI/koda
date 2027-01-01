import type { Migration } from './types';
export const cliCopies: Migration = {
  id: '20261224001200_cli_copies',
  sql: `
CREATE TABLE cli_attachment_copies (
 dir TEXT NOT NULL PRIMARY KEY,
 root TEXT NOT NULL,
 proof TEXT NOT NULL CHECK(length(proof)>0)
) STRICT;
`,
};
