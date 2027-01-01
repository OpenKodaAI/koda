import type { Migration } from './types';

export const mcpClients: Migration = {
  id: '20261223000000_mcp_clients',
  sql: `
CREATE TABLE mcp_oauth_clients (
  id TEXT PRIMARY KEY,
  issuer TEXT NOT NULL,
  method TEXT NOT NULL CHECK(method IN ('cimd','preregistered','dcr','byo')),
  client_id TEXT NOT NULL,
  bound_origin TEXT,
  client_secret_ref TEXT CHECK(client_secret_ref GLOB 'secret://sec_?*'),
  registration_access_token_ref TEXT CHECK(registration_access_token_ref GLOB 'secret://sec_?*'),
  registration_client_uri TEXT,
  redirect_uris_json TEXT NOT NULL CHECK(json_valid(redirect_uris_json) AND json_type(redirect_uris_json)='array'),
  created_at INTEGER NOT NULL,
  CHECK((method IN ('dcr','byo'))=(bound_origin IS NOT NULL)),
  CHECK(bound_origin IS NULL OR length(bound_origin)>0),
  CHECK(method='byo' OR client_secret_ref IS NULL),
  CHECK(method='dcr' OR (registration_access_token_ref IS NULL AND registration_client_uri IS NULL)),
  UNIQUE(id,issuer)
) STRICT;
CREATE UNIQUE INDEX mcp_client_registration ON mcp_oauth_clients(issuer,method,client_id,ifnull(bound_origin,''));
`,
};
