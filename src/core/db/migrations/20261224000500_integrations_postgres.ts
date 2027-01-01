import type { Migration } from './types';

export const integrationsPostgres: Migration = {
  id: '20261224000500_integrations_postgres',
  sql: `
-- The destination and vault reference are part of the signed decision. The DSN stays in the vault.
CREATE TABLE integration_postgres (
  account_id        TEXT    NOT NULL PRIMARY KEY REFERENCES integration_accounts (id) ON DELETE CASCADE,
  secret_ref        TEXT    NOT NULL CHECK (secret_ref GLOB 'secret://sec_?*'),
  host              TEXT    NOT NULL CHECK (length(host) BETWEEN 1 AND 253),
  port              INTEGER NOT NULL CHECK (port BETWEEN 1 AND 65535),
  tls               TEXT    NOT NULL CHECK (tls IN ('verify-full','require','disable')),
  risk_accepted_at  INTEGER,
  timeout_seconds   INTEGER NOT NULL DEFAULT 30 CHECK (timeout_seconds BETWEEN 1 AND 300),
  role_can_write    INTEGER CHECK (role_can_write IN (0,1)),
  mac               TEXT    NOT NULL DEFAULT 'unsigned'
) STRICT;
`,
};
