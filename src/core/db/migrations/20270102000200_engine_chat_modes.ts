import type { Migration } from './types';

/**
 * What a person allowed an agent in one chat, above the mode of the agent itself (L09 §5.1,
 * ADR 0208). The mode of a conversation carries no signature, so it can only lower. This row can
 * raise, and its MAC covers it (L03 §5.14). `own_mode` is the mode of the agent at that moment: once
 * the agent is set lower than that, the row grants nothing. There is no foreign key, because a row
 * that goes with a cascade would leave its signature behind.
 */
export const engineChatModes: Migration = {
  id: '20270102000200_engine_chat_modes',
  sql: `
CREATE TABLE chat_mode_grants (
  id              TEXT    NOT NULL PRIMARY KEY,
  conversation_id TEXT    NOT NULL,
  agent_id        TEXT    NOT NULL,
  mode            TEXT    NOT NULL CHECK (mode IN ('ask', 'auto-edit', 'full-access')),
  own_mode        TEXT    NOT NULL CHECK (own_mode IN ('plan', 'ask', 'auto-edit')),
  set_at          INTEGER NOT NULL,
  mac             TEXT    NOT NULL DEFAULT 'unsigned',
  UNIQUE (conversation_id, agent_id)
) STRICT;
`,
};
