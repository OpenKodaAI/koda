import type { Migration } from './types';

export const skillProofs: Migration = {
  id: '20261224001000_skill_proofs',
  sql: `
ALTER TABLE skill_materializations ADD COLUMN proof TEXT;
ALTER TABLE skill_external_edits ADD COLUMN proof TEXT;
`,
};
