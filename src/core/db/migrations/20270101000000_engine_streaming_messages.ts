import type { Migration } from './types';

/**
 * What still streams, for the recovery at each start (L06 §6.1, R5500). Without it a start reads
 * every message. A message is in the index only between its start and its end.
 */
export const streamingMessages: Migration = {
  id: '20270101000000_engine_streaming_messages',
  sql: `
CREATE INDEX messages_streaming ON messages (id) WHERE status = 'streaming';
`,
};
