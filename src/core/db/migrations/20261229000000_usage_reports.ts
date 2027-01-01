import type { Migration } from './types';

/**
 * Alerts on usage limits and the state of the hourly projection (L21 §2.4, §5.6, §5.7).
 *
 * `usage_projection_state` has one row. `zone` is the zone of the buckets that are not frozen, or null
 * while they are in more than one. While `target_zone` is set, rows move to it in batches and `cursor`
 * is the last ledger row moved. The buckets before `frozen_before` lost their raw rows and never
 * change again.
 */
export const usageReports: Migration = {
  id: '20261229000000_usage_reports',
  sql: `
CREATE TABLE usage_alert_rules (
  provider_id TEXT    NOT NULL PRIMARY KEY REFERENCES provider_connections (id) ON DELETE CASCADE,
  enabled     INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  threshold   REAL    NOT NULL DEFAULT 0.8 CHECK (threshold IN (0.5, 0.7, 0.8, 0.9)),
  updated_at  INTEGER NOT NULL
) STRICT;

CREATE TABLE usage_alert_state (
  provider_id   TEXT    NOT NULL REFERENCES provider_connections (id) ON DELETE CASCADE,
  credential_id TEXT    NOT NULL REFERENCES provider_credentials (id) ON DELETE CASCADE,
  window_key    TEXT    NOT NULL,
  period_key    TEXT    NOT NULL CHECK (period_key = 'open' OR period_key NOT GLOB '*[^0-9]*'),
  fired_at      INTEGER NOT NULL,
  PRIMARY KEY (provider_id, credential_id, window_key)
) STRICT;

CREATE TABLE usage_projection_state (
  id            INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
  zone          TEXT    CHECK (zone IS NOT NULL OR target_zone IS NOT NULL),
  target_zone   TEXT    CHECK (target_zone IS NULL OR zone IS NULL OR target_zone <> zone),
  cursor        TEXT    CHECK (cursor IS NULL OR target_zone IS NOT NULL),
  frozen_before TEXT    CHECK (
    frozen_before IS NULL OR frozen_before GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]T[0-2][0-9]')
) STRICT;
`,
};
