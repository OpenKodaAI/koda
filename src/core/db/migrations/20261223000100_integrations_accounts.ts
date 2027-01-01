import type { Migration } from './types';

export const integrationAccounts: Migration = {
  id: '20261223000100_integrations_accounts',
  sql: `
CREATE TABLE integration_accounts (
  id TEXT PRIMARY KEY,
  integration_id TEXT NOT NULL,
  external_id TEXT NOT NULL,
  name TEXT NOT NULL,
  handle TEXT NOT NULL,
  avatar_blob_id TEXT REFERENCES blobs(id) ON DELETE SET NULL,
  base_url TEXT,
  auth_method TEXT NOT NULL CHECK(auth_method IN (
    'oauth-mcp','device','oauth-pkce','byo-oauth','token','secret-url',
    'connection-string','cli','none','authorize-token','client-credentials')),
  grant_id TEXT UNIQUE REFERENCES mcp_oauth_grants(id) ON DELETE SET NULL,
  secret_ref TEXT CHECK(secret_ref GLOB 'secret://sec_?*'),
  client_id TEXT REFERENCES mcp_oauth_clients(id),
  granted_scopes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'connected' CHECK(status IN ('connected','expired','error')),
  status_reason TEXT CHECK(status_reason IN (
    'token_rejected','refresh_failed','missing_scope','sso_required','suspended',
    'cli_logged_out','token_expiring','vendor_auth_changed','secrets_unreadable','unreachable')),
  expires_at INTEGER,
  allow_on_hosts INTEGER NOT NULL DEFAULT 0 CHECK(allow_on_hosts IN (0,1)),
  api_secret_ref TEXT CHECK(api_secret_ref GLOB 'secret://sec_?*'),
  api_scopes TEXT NOT NULL DEFAULT '',
  region TEXT,
  is_default INTEGER NOT NULL DEFAULT 0 CHECK(is_default IN (0,1)),
  connected_at INTEGER NOT NULL,
  last_used_at INTEGER,
  checked_at INTEGER,
  CHECK(grant_id IS NULL OR client_id IS NOT NULL),
  UNIQUE(id,grant_id,client_id),
  UNIQUE(id,integration_id),
  FOREIGN KEY(grant_id,id,client_id) REFERENCES mcp_oauth_grants(id,integration_account_id,client_id)
    DEFERRABLE INITIALLY DEFERRED
) STRICT;
CREATE UNIQUE INDEX integration_identity ON integration_accounts(integration_id,external_id,ifnull(base_url,''));
CREATE UNIQUE INDEX integration_default ON integration_accounts(integration_id) WHERE is_default=1;
CREATE INDEX integration_health ON integration_accounts(status,checked_at);

CREATE TABLE integration_account_agents (
  account_id TEXT NOT NULL REFERENCES integration_accounts(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  PRIMARY KEY(account_id,agent_id)
) STRICT;
CREATE INDEX integration_agents ON integration_account_agents(agent_id,account_id);

CREATE TABLE integration_grants (
  integration_id TEXT NOT NULL,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  access TEXT NOT NULL DEFAULT 'off' CHECK(access IN ('off','read','write')),
  ask_first INTEGER NOT NULL DEFAULT 1 CHECK(ask_first IN (0,1)),
  reply_in_place INTEGER NOT NULL DEFAULT 0 CHECK(reply_in_place IN (0,1)),
  mac TEXT NOT NULL DEFAULT 'unsigned',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(integration_id,agent_id)
) STRICT;
CREATE INDEX integration_grants_agent ON integration_grants(agent_id);

CREATE TABLE integration_scope_policy (
  integration_id TEXT NOT NULL,
  scope_id TEXT NOT NULL,
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
  PRIMARY KEY(integration_id,scope_id)
) STRICT;

CREATE TABLE integration_activity (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  integration_id TEXT NOT NULL,
  agent_id TEXT,
  run_id TEXT,
  tool TEXT,
  action_key TEXT NOT NULL,
  action_params_json TEXT NOT NULL CHECK(json_valid(action_params_json) AND json_type(action_params_json)='object'),
  result TEXT NOT NULL CHECK(result IN ('pending','success','failure')),
  at INTEGER NOT NULL,
  FOREIGN KEY(account_id,integration_id) REFERENCES integration_accounts(id,integration_id) ON DELETE CASCADE
) STRICT;
CREATE INDEX integration_activity_time ON integration_activity(integration_id,at DESC,id DESC);
CREATE INDEX integration_account_time ON integration_activity(account_id,at DESC,id DESC);

CREATE TABLE integration_host_grants (
  id TEXT PRIMARY KEY,
  account_id TEXT REFERENCES integration_accounts(id) ON DELETE SET NULL,
  integration_id TEXT NOT NULL,
  account_label TEXT NOT NULL,
  host_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('oauth-grant','copy')),
  vault_ref TEXT NOT NULL,
  revoke_secret_ref TEXT CHECK(revoke_secret_ref GLOB 'secret://sec_?*'),
  revocation TEXT NOT NULL CHECK(revocation IN ('endpoint','manual','none')),
  status TEXT NOT NULL CHECK(status IN ('push_owed','active','needs_reauthorize','revoke_owed','revoked')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK(account_id IS NOT NULL OR status='revoke_owed'),
  CHECK((kind='copy' AND revocation='none' AND revoke_secret_ref IS NULL)
     OR (kind='oauth-grant' AND revocation<>'none')),
  FOREIGN KEY(account_id,integration_id) REFERENCES integration_accounts(id,integration_id)
    DEFERRABLE INITIALLY DEFERRED
) STRICT;
CREATE UNIQUE INDEX integration_live_host ON integration_host_grants(account_id,host_id)
  WHERE status<>'revoked' AND account_id IS NOT NULL;
CREATE INDEX integration_owed_host ON integration_host_grants(host_id,status);
CREATE TRIGGER integration_forget_revoked BEFORE DELETE ON integration_accounts
BEGIN
  DELETE FROM integration_host_grants WHERE account_id=OLD.id AND status='revoked';
END;
`,
};
