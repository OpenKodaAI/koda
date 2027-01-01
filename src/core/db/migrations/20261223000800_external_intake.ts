import type { Migration } from './types';

export const externalIntake: Migration = {
  id: '20261223000800_external_intake',
  sql: `
CREATE TABLE bridge_chat_buffer (
  account_id TEXT NOT NULL REFERENCES integration_accounts(id) ON DELETE CASCADE,
  chat_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  sender_name TEXT NOT NULL,
  text TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  PRIMARY KEY(account_id,chat_id,message_id)
) STRICT;
CREATE INDEX bridge_buffer_recent
  ON bridge_chat_buffer(account_id,chat_id,received_at DESC,message_id DESC);

CREATE TABLE engine_external_deliveries (
  thread_key TEXT NOT NULL,
  delivery_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  instruction_source TEXT NOT NULL CHECK(instruction_source IN ('owner','agent','external')),
  PRIMARY KEY(thread_key,delivery_id)
) STRICT;
CREATE INDEX engine_deliveries_conversation ON engine_external_deliveries(conversation_id);
`,
};
