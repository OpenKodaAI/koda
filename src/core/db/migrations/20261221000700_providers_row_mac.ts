import type { Migration } from './types';

/**
 * R102 at M3 (L03 §5.14, L04 §2.2): `model_defaults.fallback_allow_crossing` and
 * `provider_credentials.rotate_on_limit` are consents, covered rows like
 * `agents.fallback_allow_crossing`. Each table gains the row's MAC, `unsigned` until the owner's
 * first signed write (or the legacy seal, R104).
 */
export const providersRowMac: Migration = {
  id: '20261221000700_providers_row_mac',
  sql: `
ALTER TABLE model_defaults ADD COLUMN mac TEXT NOT NULL DEFAULT 'unsigned';
ALTER TABLE provider_credentials ADD COLUMN mac TEXT NOT NULL DEFAULT 'unsigned';
`,
};
