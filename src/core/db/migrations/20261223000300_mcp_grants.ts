import type { Migration } from './types';

export const mcpGrants: Migration = {
  id: '20261223000300_mcp_grants',
  sql: `
CREATE TABLE mcp_oauth_grants (
  id TEXT PRIMARY KEY,
  server_id TEXT UNIQUE REFERENCES mcp_servers(id) ON DELETE CASCADE,
  integration_account_id TEXT UNIQUE REFERENCES integration_accounts(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  resource TEXT NOT NULL,
  issuer TEXT NOT NULL,
  access_token_ref TEXT NOT NULL CHECK(access_token_ref GLOB 'secret://sec_?*'),
  refresh_token_ref TEXT CHECK(refresh_token_ref GLOB 'secret://sec_?*'),
  token_type TEXT NOT NULL CHECK(token_type='Bearer'),
  scope TEXT,
  expires_at INTEGER,
  status TEXT NOT NULL CHECK(status IN ('valid','refreshing','expired','revoked')),
  updated_at INTEGER NOT NULL,
  UNIQUE(id,integration_account_id,client_id),
  FOREIGN KEY(client_id,issuer) REFERENCES mcp_oauth_clients(id,issuer),
  FOREIGN KEY(integration_account_id,id,client_id) REFERENCES integration_accounts(id,grant_id,client_id)
    DEFERRABLE INITIALLY DEFERRED,
  CHECK((server_id IS NULL)<>(integration_account_id IS NULL))
) STRICT;
CREATE INDEX mcp_grant_refresh ON mcp_oauth_grants(status,expires_at);
CREATE INDEX mcp_grant_client ON mcp_oauth_grants(client_id);
`,
};
