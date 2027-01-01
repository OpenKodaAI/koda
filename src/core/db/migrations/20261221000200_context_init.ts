import type { Migration } from './types';

/**
 * Context accounting (L07 §2): `context_snapshots` (projection, latest `ContextUsage` per session),
 * `message_token_estimates` and `section_token_cache` (caches) and `token_calibration` (source).
 *
 * Omitted: `compactions` and `context_prunes` are M4 (compaction, L07 §1.4 split of the M3 plan).
 * `message_token_estimates.message_id` has no FK so a projection rebuild of `messages` does not
 * cascade into the cache; stale rows are trimmed by the owner.
 */
export const contextInit: Migration = {
  id: '20261221000200_context_init',
  sql: `
CREATE TABLE context_snapshots (
  session_id    TEXT    NOT NULL PRIMARY KEY REFERENCES sessions (id) ON DELETE CASCADE,
  model_id      TEXT,
  limit_tokens  INTEGER CHECK (limit_tokens IS NULL OR limit_tokens > 0),
  auto_compact  TEXT    NOT NULL CHECK (
                  auto_compact IN ('auto', 'off')
                  OR (auto_compact GLOB '0.[0-9][0-9]'
                      AND CAST(auto_compact AS REAL) BETWEEN 0.5 AND 0.95)),
  buffer_tokens INTEGER NOT NULL DEFAULT 0 CHECK (buffer_tokens >= 0),
  categories    TEXT    NOT NULL DEFAULT '[]' CHECK (json_valid(categories)),
  deferred      TEXT    NOT NULL DEFAULT '[]' CHECK (json_valid(deferred)),
  dropped       TEXT    NOT NULL DEFAULT '[]' CHECK (json_valid(dropped)),
  used_tokens   INTEGER CHECK (used_tokens IS NULL OR used_tokens >= 0),
  source        TEXT    NOT NULL CHECK (source IN ('provider', 'estimate', 'runtime', 'unknown')),
  as_of_seq     INTEGER NOT NULL DEFAULT 0 CHECK (as_of_seq >= 0),
  updated_at    INTEGER NOT NULL
) STRICT;

CREATE TABLE message_token_estimates (
  message_id TEXT    NOT NULL PRIMARY KEY,
  estimate   INTEGER NOT NULL CHECK (estimate >= 0),
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE section_token_cache (
  hash           TEXT    NOT NULL PRIMARY KEY CHECK (length(hash) = 64),
  estimate       INTEGER NOT NULL CHECK (estimate >= 0),
  provider_count INTEGER CHECK (provider_count IS NULL OR provider_count >= 0),
  model_family   TEXT,
  created_at     INTEGER NOT NULL
) STRICT;
CREATE INDEX section_token_cache_age ON section_token_cache (created_at);

CREATE TABLE token_calibration (
  model_slug TEXT    NOT NULL PRIMARY KEY,
  ratio      REAL    NOT NULL CHECK (ratio > 0),
  samples    INTEGER NOT NULL DEFAULT 0 CHECK (samples >= 0),
  updated_at INTEGER NOT NULL
) STRICT;
`,
};
