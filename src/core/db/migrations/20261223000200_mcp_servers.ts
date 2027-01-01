import type { Migration } from './types';

export const mcpServers: Migration = {
  id: '20261223000200_mcp_servers',
  sql: `
CREATE TABLE mcp_servers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 40 AND name GLOB '[a-z0-9]*' AND name NOT GLOB '*[^a-z0-9_-]*'),
  transport TEXT NOT NULL CHECK(transport IN ('stdio','http')),
  origin TEXT NOT NULL DEFAULT 'user' CHECK(origin IN ('user','registry','import','integration')),
  integration_account_id TEXT REFERENCES integration_accounts(id) ON DELETE CASCADE,
  scope_kind TEXT NOT NULL DEFAULT 'workspace' CHECK(scope_kind IN ('workspace','agent','project')),
  scope_id TEXT,
  host_id TEXT,
  launch_kind TEXT CHECK(launch_kind IN ('npm','pypi','oci','binary')),
  package_name TEXT,
  package_version TEXT,
  package_integrity TEXT,
  lock_hash TEXT,
  lock_blob_id TEXT REFERENCES blobs(id),
  file_hashes_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(file_hashes_json) AND json_type(file_hashes_json)='array'),
  command TEXT,
  args_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(args_json) AND json_type(args_json)='array'),
  cwd TEXT,
  env_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(env_json) AND json_type(env_json)='array'),
  url TEXT,
  url_ref TEXT CHECK(url_ref GLOB 'secret://sec_?*'),
  oauth_allowed_origins_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(oauth_allowed_origins_json) AND json_type(oauth_allowed_origins_json)='array'),
  app_origins_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(app_origins_json) AND json_type(app_origins_json)='array'),
  headers_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(headers_json) AND json_type(headers_json)='array'),
  auth_kind TEXT NOT NULL DEFAULT 'none' CHECK(auth_kind IN ('none','oauth','headers')),
  sandbox INTEGER NOT NULL DEFAULT 0 CHECK(sandbox IN (0,1)),
  sandbox_hosts_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(sandbox_hosts_json) AND json_type(sandbox_hosts_json)='array'),
  run_install_scripts INTEGER NOT NULL DEFAULT 0 CHECK(run_install_scripts IN (0,1)),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
  config_hash TEXT NOT NULL CHECK(length(config_hash)=64 AND config_hash NOT GLOB '*[^0-9a-f]*'),
  consented_hash TEXT,
  auto_accept_tool_changes INTEGER NOT NULL DEFAULT 0 CHECK(auto_accept_tool_changes IN (0,1)),
  call_timeout_ms INTEGER NOT NULL DEFAULT 120000 CHECK(call_timeout_ms BETWEEN 5000 AND 1800000),
  concurrency INTEGER NOT NULL DEFAULT 8 CHECK(concurrency BETWEEN 1 AND 32),
  idle_stop_ms INTEGER NOT NULL DEFAULT 900000 CHECK(idle_stop_ms=0 OR idle_stop_ms BETWEEN 60000 AND 7200000),
  registry_ref TEXT,
  import_source TEXT CHECK(import_source IN ('claude-user','claude-project','claude-desktop','codex','cursor-user','cursor-project')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK((origin='integration')=(integration_account_id IS NOT NULL)),
  CHECK((scope_kind='workspace' AND scope_id IS NULL)
    OR (scope_kind='agent' AND scope_id IS NOT NULL AND scope_id GLOB 'agt_?*')
    OR (scope_kind='project' AND scope_id IS NOT NULL AND scope_id GLOB 'rep_?*')),
  CHECK((transport='stdio' AND launch_kind IS NOT NULL AND url IS NULL AND url_ref IS NULL AND auth_kind='none')
    OR (transport='http' AND launch_kind IS NULL AND command IS NULL AND host_id IS NULL AND url IS NOT NULL)),
  CHECK(enabled=0 OR consented_hash IS config_hash)
) STRICT;
CREATE UNIQUE INDEX mcp_scoped_name ON mcp_servers(scope_kind,ifnull(scope_id,''),name);
CREATE INDEX mcp_account ON mcp_servers(integration_account_id);
CREATE INDEX mcp_enabled ON mcp_servers(enabled);

CREATE TABLE mcp_tools (
  server_id TEXT NOT NULL REFERENCES mcp_servers(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  exposed_name TEXT NOT NULL,
  title TEXT,
  description TEXT,
  input_schema_json TEXT NOT NULL CHECK(json_valid(input_schema_json)),
  output_schema_json TEXT CHECK(output_schema_json IS NULL OR json_valid(output_schema_json)),
  annotations_json TEXT CHECK(annotations_json IS NULL OR json_valid(annotations_json)),
  def_hash TEXT NOT NULL,
  approved_hash TEXT,
  approved_definition_json TEXT CHECK(approved_definition_json IS NULL OR json_valid(approved_definition_json)),
  rejected_hash TEXT,
  state TEXT NOT NULL CHECK(state IN ('pending','approved','changed','rejected','removed')),
  user_enabled INTEGER NOT NULL DEFAULT 1 CHECK(user_enabled IN (0,1)),
  risk_json TEXT NOT NULL CHECK(json_valid(risk_json) AND json_type(risk_json)='array'),
  ui_resource_uri TEXT,
  seen_at INTEGER NOT NULL,
  PRIMARY KEY(server_id,name),
  UNIQUE(server_id,exposed_name),
  CHECK(state<>'approved' OR approved_hash IS def_hash)
) STRICT;
CREATE INDEX mcp_tool_state ON mcp_tools(server_id,state);

CREATE TABLE mcp_registry_cache (
  server_name TEXT NOT NULL,
  version TEXT NOT NULL,
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY(server_name,version)
) STRICT;

CREATE TABLE mcp_elicitations (
  id TEXT PRIMARY KEY,
  server_id TEXT NOT NULL REFERENCES mcp_servers(id) ON DELETE CASCADE,
  session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE,
  run_id TEXT REFERENCES runs(id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK(mode IN ('form','url')),
  schema_json TEXT NOT NULL CHECK(json_valid(schema_json)),
  state TEXT NOT NULL CHECK(state IN ('pending','accepted','declined','cancelled','expired')),
  created_at INTEGER NOT NULL,
  answered_at INTEGER,
  CHECK(state<>'pending' OR (session_id IS NOT NULL AND run_id IS NOT NULL))
) STRICT;
CREATE INDEX mcp_elicitation_run ON mcp_elicitations(run_id,state);

CREATE TABLE mcp_runtimes (
  kind TEXT PRIMARY KEY CHECK(kind IN ('node','uv')),
  version TEXT NOT NULL,
  path TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  consented_major INTEGER NOT NULL CHECK(consented_major>=0),
  consented_at INTEGER NOT NULL,
  installed_at INTEGER NOT NULL,
  last_used_at INTEGER
) STRICT;
CREATE TABLE mcp_runtime_failures (
  kind TEXT NOT NULL CHECK(kind IN ('node','uv')),
  sha256 TEXT NOT NULL,
  failed_at INTEGER NOT NULL,
  PRIMARY KEY(kind,sha256)
) STRICT;
`,
};
