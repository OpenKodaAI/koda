import type { Migration } from './types';

/**
 * How events from connected apps come in once (L18 §2.3, §2.5): polls, vendor subscriptions, the
 * last seen state of each item, the shared deduplication keys, what an agent wrote to a vendor and
 * the cursors of the durable consumers. The three cursors kept in `kernel_meta` until M6 move
 * here with their position, so no consumer starts over.
 */
export const eventIntake: Migration = {
  id: '20261225000600_event_intake',
  sql: `
CREATE TABLE event_polls (
  source        TEXT    NOT NULL,
  account_id    TEXT    NOT NULL,
  resource      TEXT    NOT NULL,
  etag          TEXT,
  last_modified TEXT,
  watermark     TEXT,
  cursor        TEXT,
  mode          TEXT    NOT NULL DEFAULT 'primary' CHECK (mode IN ('primary', 'reconcile')),
  interval_s    INTEGER NOT NULL CHECK (interval_s > 0),
  next_poll_at  INTEGER NOT NULL,
  failures      INTEGER NOT NULL DEFAULT 0 CHECK (failures >= 0),
  last_error    TEXT,
  PRIMARY KEY (source, account_id, resource)
) STRICT;
CREATE INDEX event_polls_due ON event_polls (next_poll_at);

CREATE TABLE event_subscriptions (
  id                TEXT    NOT NULL PRIMARY KEY,
  source            TEXT    NOT NULL,
  account_id        TEXT    NOT NULL REFERENCES integration_accounts (id) ON DELETE CASCADE,
  resource          TEXT    NOT NULL,
  receiver          TEXT    NOT NULL DEFAULT 'desktop'
                      CHECK (receiver = 'desktop' OR receiver GLOB 'host:hst_*'),
  token             TEXT    NOT NULL UNIQUE,
  secret_ref        TEXT    CHECK (secret_ref IS NULL OR secret_ref GLOB 'secret://sec_*'),
  scheme            TEXT    NOT NULL,
  registration      TEXT    NOT NULL CHECK (registration IN ('koda', 'manual')),
  vendor_hook_id    TEXT,
  state             TEXT    NOT NULL DEFAULT 'pending'
                      CHECK (state IN ('pending', 'verified', 'failing')),
  reachability      TEXT    NOT NULL CHECK (reachability IN ('tunnel', 'relay', 'host')),
  last_delivery_at  INTEGER,
  last_verified_at  INTEGER,
  last_throttled_at INTEGER,
  last_error        TEXT,
  created_at        INTEGER NOT NULL,
  UNIQUE (source, account_id, resource, receiver)
) STRICT;
CREATE INDEX event_subscriptions_account ON event_subscriptions (account_id);

CREATE TABLE event_items (
  source         TEXT    NOT NULL,
  account_id     TEXT    NOT NULL,
  item_id        TEXT    NOT NULL,
  fields         TEXT    NOT NULL CHECK (json_valid(fields)),
  vendor_version TEXT,
  change_seq     INTEGER NOT NULL DEFAULT 0 CHECK (change_seq >= 0),
  updated_at     INTEGER NOT NULL,
  PRIMARY KEY (source, account_id, item_id)
) STRICT;
CREATE INDEX event_items_age ON event_items (updated_at);

CREATE TABLE event_keys (
  source     TEXT    NOT NULL,
  account_id TEXT    NOT NULL,
  dedup_key  TEXT    NOT NULL,
  event_id   TEXT,
  via        TEXT    NOT NULL CHECK (via IN ('poll', 'webhook', 'stream')),
  seen_at    INTEGER NOT NULL,
  PRIMARY KEY (source, account_id, dedup_key),
  CHECK (event_id IS NOT NULL OR dedup_key GLOB 'dlv:*')
) STRICT;
CREATE INDEX event_keys_age ON event_keys (seen_at);

CREATE TABLE automation_handled_keys (
  automation_id TEXT    NOT NULL REFERENCES automations (id) ON DELETE CASCADE,
  form          TEXT    NOT NULL CHECK (form IN ('key', 'value')),
  dedup_key     TEXT    NOT NULL,
  host_id       TEXT    NOT NULL,
  at            INTEGER NOT NULL,
  through       INTEGER NOT NULL,
  PRIMARY KEY (automation_id, dedup_key)
) STRICT;
CREATE INDEX automation_handled_keys_age ON automation_handled_keys (at);

CREATE TABLE vendor_writes (
  source        TEXT    NOT NULL,
  account_id    TEXT    NOT NULL,
  vendor_id     TEXT    NOT NULL,
  run_id        TEXT    NOT NULL,
  automation_id TEXT,
  chain_depth   INTEGER NOT NULL DEFAULT 0 CHECK (chain_depth >= 0),
  at            INTEGER NOT NULL,
  actor_id      TEXT,
  PRIMARY KEY (source, account_id, vendor_id),
  CHECK (actor_id IS NULL OR vendor_id GLOB 'actor:*')
) STRICT;
CREATE INDEX vendor_writes_age ON vendor_writes (at);
CREATE INDEX vendor_writes_actor ON vendor_writes (source, account_id, actor_id, at)
  WHERE actor_id IS NOT NULL;

CREATE TABLE event_cursors (
  consumer   TEXT    NOT NULL PRIMARY KEY,
  last_seq   INTEGER NOT NULL CHECK (last_seq >= 0),
  updated_at INTEGER NOT NULL
) STRICT;
INSERT INTO event_cursors (consumer, last_seq, updated_at)
  SELECT CASE key WHEN 'consumer.activity.cursor' THEN 'activity' ELSE substr(key, 10) END,
         CAST(value AS INTEGER), updated_at
    FROM kernel_meta
   WHERE key IN ('consumer.inbox', 'consumer.needs-you', 'consumer.activity.cursor')
     AND json_type(value) = 'integer' AND CAST(value AS INTEGER) >= 0;
DELETE FROM kernel_meta
 WHERE key IN ('consumer.inbox', 'consumer.needs-you', 'consumer.activity.cursor');
`,
};
