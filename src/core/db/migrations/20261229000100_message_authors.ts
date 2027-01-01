import type { Migration } from './types';

/** The messages an agent wrote in the last days, for its overview (L10 §5.6.3). */
export const messageAuthors: Migration = {
  id: '20261229000100_message_authors',
  sql: `
CREATE INDEX messages_author ON messages (author_agent_id, created_at) WHERE author_agent_id IS NOT NULL;
`,
};
