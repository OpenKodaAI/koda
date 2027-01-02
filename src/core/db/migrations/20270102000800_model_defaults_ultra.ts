import type { Migration } from './types';

/**
 * The ladder of L04 §5.6 gains `ultra` above `max`, and the default level of the workspace can hold
 * it (L04 §2.9, ADR 0210). `model_defaults` is built again, because SQLite changes no CHECK in
 * place. Its one row keeps every value, with the MAC that covers its consent (L03 §5.14). The other
 * columns that hold a level are free text.
 */
export const modelDefaultsUltra: Migration = {
  id: '20270102000800_model_defaults_ultra',
  sql: `
CREATE TABLE model_defaults_new (
  id                      INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
  chat_model_id           TEXT,
  coding_model_id         TEXT,
  fast_model_id           TEXT,
  title_model_id          TEXT,
  fallback_model_id       TEXT,
  fallback_enabled        INTEGER NOT NULL DEFAULT 1 CHECK (fallback_enabled IN (0, 1)),
  fallback_allow_crossing INTEGER NOT NULL DEFAULT 0 CHECK (fallback_allow_crossing IN (0, 1)),
  effort                  TEXT    NOT NULL DEFAULT 'medium'
                            CHECK (effort IN ('none', 'minimal', 'low', 'medium', 'high', 'xhigh',
                                              'max', 'ultra')),
  rev                     INTEGER NOT NULL DEFAULT 1 CHECK (rev >= 1),
  updated_at              INTEGER NOT NULL DEFAULT 0,
  mac                     TEXT    NOT NULL DEFAULT 'unsigned'
) STRICT;
INSERT INTO model_defaults_new (id, chat_model_id, coding_model_id, fast_model_id, title_model_id,
  fallback_model_id, fallback_enabled, fallback_allow_crossing, effort, rev, updated_at, mac)
SELECT id, chat_model_id, coding_model_id, fast_model_id, title_model_id,
  fallback_model_id, fallback_enabled, fallback_allow_crossing, effort, rev, updated_at, mac
FROM model_defaults;
DROP TABLE model_defaults;
ALTER TABLE model_defaults_new RENAME TO model_defaults;
`,
};
