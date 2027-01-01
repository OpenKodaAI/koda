import type { Migration } from './types';

/**
 * A host that goes back in a conversation has done so before its answer is here. The desktop notes
 * what it asked first, so that a link that breaks in between loses nothing (L24b §5.24, R5321).
 */
export const owedRewinds: Migration = {
  id: '20261231000700_owed_rewinds',
  sql: `
ALTER TABLE host_sync ADD COLUMN pending_rewinds TEXT NOT NULL DEFAULT '[]'
  CHECK (json_type(pending_rewinds) = 'array');
`,
};
