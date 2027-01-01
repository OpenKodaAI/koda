import type { Migration } from './types';

/**
 * `model_defaults` (L04 §2.9, R99): the one-row workspace `ModelDefaults` of L04 §5.8, owned by
 * model-policy. Model ids have no foreign key: they name `models.id`, a rebuildable projection.
 * The row is inserted here with every model null (`chat`/`coding` are set when a connection is
 * first connected). `fallback_allow_crossing` is a consent written `unsigned` until L03's row MAC
 * covers it at M3 (R102); no MAC column exists yet (R98 c). The effort CHECK is the L04 §5.6 ladder.
 */
export const modelDefaults: Migration = {
  id: '20261218000100_model_defaults',
  sql: `
CREATE TABLE model_defaults (
  id                      INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
  chat_model_id           TEXT,
  coding_model_id         TEXT,
  fast_model_id           TEXT,
  title_model_id          TEXT,
  fallback_model_id       TEXT,
  fallback_enabled        INTEGER NOT NULL DEFAULT 1 CHECK (fallback_enabled IN (0, 1)),
  fallback_allow_crossing INTEGER NOT NULL DEFAULT 0 CHECK (fallback_allow_crossing IN (0, 1)),
  effort                  TEXT    NOT NULL DEFAULT 'medium'
                            CHECK (effort IN ('none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max')),
  rev                     INTEGER NOT NULL DEFAULT 1 CHECK (rev >= 1),
  updated_at              INTEGER NOT NULL DEFAULT 0
) STRICT;

INSERT INTO model_defaults (id) VALUES (1);
`,
};
