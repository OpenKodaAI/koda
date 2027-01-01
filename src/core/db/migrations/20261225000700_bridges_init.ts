import type { Migration } from './types';

/**
 * Chat bridges (L18 §2.3, §5.14): who is paired, the open pairing code of each account, the
 * conversation of each account, chat and sender, what was dropped and the limits. Codes are stored
 * as hashes. The message buffer has existed since M5. A final reply stays in `bridge_replies` until
 * the vendor confirmed it, a received message stays in `bridge_inbox` until it was handled, and `bridge_cursors` holds how far each transport has read. A reply goes
 * with its run and its message, so also with their conversation.
 *
 * The limit of messages per rolling hour reads the newest rows of a thread (account, chat and
 * sender) in `engine_external_deliveries`, so the index below has the order of that query: message
 * ids sort by time. Those rows are also what makes a repeated delivery start nothing. They go only
 * with their conversation. A later retention must keep at least the hour and the vendors' longest
 * repeat, which is 7 days (WhatsApp).
 */
export const bridgesInit: Migration = {
  id: '20261225000700_bridges_init',
  sql: `
CREATE TABLE bridge_pairings (
  account_id       TEXT    NOT NULL REFERENCES integration_accounts (id) ON DELETE CASCADE,
  external_user_id TEXT    NOT NULL CHECK (length(external_user_id) BETWEEN 1 AND 256),
  label            TEXT    NOT NULL CHECK (length(label) <= 80),
  is_owner         INTEGER NOT NULL DEFAULT 0 CHECK (is_owner IN (0, 1)),
  paired_at        INTEGER NOT NULL,
  paused_notice_at INTEGER,
  PRIMARY KEY (account_id, external_user_id)
) STRICT;

CREATE TABLE bridge_codes (
  account_id     TEXT    NOT NULL PRIMARY KEY REFERENCES integration_accounts (id) ON DELETE CASCADE,
  code_hash      TEXT    NOT NULL CHECK (length(code_hash) = 64),
  expires_at     INTEGER NOT NULL,
  is_owner       INTEGER NOT NULL DEFAULT 0 CHECK (is_owner IN (0, 1)),
  wrong_attempts INTEGER NOT NULL DEFAULT 0 CHECK (wrong_attempts >= 0)
) STRICT;

CREATE TABLE bridge_chats (
  account_id         TEXT    NOT NULL REFERENCES integration_accounts (id) ON DELETE CASCADE,
  chat_id            TEXT    NOT NULL,
  external_user_id   TEXT    NOT NULL,
  conversation_id    TEXT    NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  last_message_at    INTEGER,
  slowdown_notice_at INTEGER,
  PRIMARY KEY (account_id, chat_id, external_user_id)
) STRICT;
CREATE INDEX bridge_chats_conversation ON bridge_chats (conversation_id);

CREATE TABLE bridge_drops (
  account_id     TEXT    NOT NULL REFERENCES integration_accounts (id) ON DELETE CASCADE,
  chat_id        TEXT    NOT NULL,
  reason         TEXT    NOT NULL CHECK (reason IN (
                   'unpaired', 'kill-switch', 'rate', 'agent-archived', 'audience')),
  dropped_count  INTEGER NOT NULL DEFAULT 0 CHECK (dropped_count >= 0),
  last_notice_at INTEGER,
  PRIMARY KEY (account_id, chat_id, reason)
) STRICT;

CREATE TABLE bridge_settings (
  account_id          TEXT    NOT NULL PRIMARY KEY REFERENCES integration_accounts (id) ON DELETE CASCADE,
  transcribe_voice    INTEGER NOT NULL DEFAULT 0 CHECK (transcribe_voice IN (0, 1)),
  transcribe_ack_at   INTEGER,
  transcribe_model    TEXT,
  sender_hourly_limit INTEGER NOT NULL DEFAULT 30 CHECK (sender_hourly_limit BETWEEN 1 AND 300),
  sender_queue_limit  INTEGER NOT NULL DEFAULT 5 CHECK (sender_queue_limit BETWEEN 1 AND 20),
  template_name       TEXT CHECK (length(template_name) BETWEEN 1 AND 512),
  template_language   TEXT CHECK (length(template_language) BETWEEN 2 AND 6),
  CHECK (transcribe_voice = 0 OR (transcribe_ack_at IS NOT NULL AND transcribe_model IS NOT NULL)),
  CHECK ((template_name IS NULL) = (template_language IS NULL))
) STRICT;

CREATE TABLE bridge_replies (
  run_id           TEXT    NOT NULL PRIMARY KEY REFERENCES runs (id) ON DELETE CASCADE,
  account_id       TEXT    NOT NULL REFERENCES integration_accounts (id) ON DELETE CASCADE,
  chat_id          TEXT    NOT NULL,
  external_user_id TEXT    NOT NULL,
  reply_to         TEXT    NOT NULL,
  message_id       TEXT    NOT NULL REFERENCES messages (id) ON DELETE CASCADE,
  state            TEXT    NOT NULL DEFAULT 'queued'
                           CHECK (state IN ('queued', 'sending', 'held', 'uncertain')),
  sent_parts       INTEGER NOT NULL DEFAULT 0 CHECK (sent_parts >= 0),
  created_at       INTEGER NOT NULL
) STRICT;
CREATE INDEX bridge_replies_account ON bridge_replies (account_id, state);
CREATE INDEX bridge_replies_message ON bridge_replies (message_id);

CREATE INDEX engine_external_deliveries_recent
  ON engine_external_deliveries (thread_key, message_id);

CREATE TABLE bridge_inbox (
  account_id  TEXT    NOT NULL REFERENCES integration_accounts (id) ON DELETE CASCADE,
  message_id  TEXT    NOT NULL,
  message     TEXT    NOT NULL CHECK (json_valid(message)),
  received_at INTEGER NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  PRIMARY KEY (account_id, message_id)
) STRICT;

CREATE TABLE bridge_cursors (
  account_id TEXT NOT NULL REFERENCES integration_accounts (id) ON DELETE CASCADE,
  channel    TEXT NOT NULL,
  position   TEXT NOT NULL CHECK (length(position) BETWEEN 1 AND 512),
  PRIMARY KEY (account_id, channel)
) STRICT;
`,
};
