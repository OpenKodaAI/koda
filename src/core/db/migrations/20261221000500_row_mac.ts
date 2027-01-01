import type { Migration } from './types';

/**
 * Row MAC support (L03 §2, §5.14; L02 §5.4): the uncovered overlay `guardrail_narrowings` (a row
 * can only narrow, so it carries no MAC by design) and the `settings.mac` column that the
 * `guardrails.*` keys are signed in (L09 §2.5).
 *
 * No data change: existing rows keep `'unsigned'` until the sealing step (code, not SQL; Q3) signs
 * them at the first unlock and records `guardrail.legacySealDone` in `kernel_meta`.
 */
export const rowMac: Migration = {
  id: '20261221000500_row_mac',
  sql: `
CREATE TABLE guardrail_narrowings (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  tbl     TEXT    NOT NULL,
  row_key TEXT    NOT NULL,
  col     TEXT    NOT NULL,
  value   TEXT    NOT NULL CHECK (json_valid(value) AND (col <> '*' OR value = '"revoked"')),
  at      INTEGER NOT NULL,
  by      TEXT    NOT NULL
) STRICT;
CREATE INDEX guardrail_narrowings_row ON guardrail_narrowings (tbl, row_key);

ALTER TABLE settings ADD COLUMN mac TEXT NOT NULL DEFAULT 'unsigned';
`,
};
