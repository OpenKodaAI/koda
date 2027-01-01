import type { Migration } from './types';

/** What each target did with an inbox item (L25 §2.3). Local to this machine. */
export const notificationLog: Migration = {
  id: '20261225001000_notification_log',
  sql: `
CREATE TABLE notification_log (
  inbox_item_id TEXT    NOT NULL REFERENCES inbox_items (id) ON DELETE CASCADE,
  target        TEXT    NOT NULL CHECK (target = 'os' OR target GLOB 'device:dev_*'),
  state         TEXT    NOT NULL CHECK (state IN ('shown', 'suppressed', 'escalated', 'failed')),
  reason        TEXT    CHECK (reason IS NULL OR reason IN (
                  'active', 'dnd', 'visible', 'os-denied', 'preference')),
  at            INTEGER NOT NULL,
  PRIMARY KEY (inbox_item_id, target)
) STRICT;
`,
};
