import type { Migration } from './types';

/**
 * L07 §2 `context_sent_results`: the exact text the model was sent for a tool call (truncated,
 * redacted, enveloped), so history replays it byte for byte after a restart instead of the
 * 2,000-character preview (L07 §5.1 section 12, §5.9; adv-m3 renderer #6).
 */
export const contextSentResults: Migration = {
  id: '20261221000900_context_sent_results',
  sql: `
CREATE TABLE context_sent_results (
  step_id    TEXT    NOT NULL PRIMARY KEY REFERENCES steps (id) ON DELETE CASCADE,
  text       TEXT    NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
`,
};
