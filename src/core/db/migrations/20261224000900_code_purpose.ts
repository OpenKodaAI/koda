import type { Migration } from './types';

export const codePurpose: Migration = {
  id: '20261224000900_code_purpose',
  sql: `
ALTER TABLE runs ADD COLUMN code_purpose TEXT CHECK (
 code_purpose IS NULL OR (permission_mode='plan' AND code_purpose IN ('review','explain-failure'))
);
`,
};
