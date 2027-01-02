# L15 — MCP: servers, transports, OAuth, consent and tool exposure

Milestone M5. Module `src/core/mcp`. Depends on L01 (process supervision, change feed), L02
(storage), L03 (vault, `secret://` refs, child env), L06 (session events, blocks), L07 (context and
deferred tools), L08 (tool registry, `tool_search`, tool-call lifecycle, `Workspace` port), L09
(guardrails, approvals, taint, sandbox, path denylist), L24 (remote principals), L24b (hosts and
remote-core runs). Integrations that are "a remote MCP server plus skills" reuse everything here
(L16).

## 1. Purpose and scope

Covers:

- The MCP server manager: configuration, consent, lifecycle, supervision and logs of **stdio** and
  **Streamable HTTP** servers, using the official v2 TypeScript client
  (`@modelcontextprotocol/client` 2.5.0, ADR 0056, S3). The client accepts a supervised
  stdio pipe or a Streamable HTTP transport with a guarded request function. Neither
  path inherits credentials from the Core's process environment.
- OAuth 2.1 for HTTP servers: Protected Resource Metadata discovery, resource indicators, client
  registration (in the order of §5.8: pre-registered, CIMD, DCR, BYO), loopback redirect in the
  system browser,
  issuer and audience checks, refresh, no token passthrough.
- How server tools, resources and prompts reach agents: namespacing, hash pinning with re-consent,
  deferred loading (feeding L08's single `tool_search`, R6), elicitation as a `form` block, MCP
  Apps in opaque-origin frames on the desktop and on paired devices (M5, behind the
  `labs.mcpApps` opt-in, default off; R32).
- The **managed runtime** (R66): a pinned, checksum-verified Node and `uv` that Koda downloads
  after consent when the system has none new enough (§5.17); and every launch kind on remote hosts
  (R70 (2), §5.15).
- The Core-internal call path other modules use to reach an account's MCP tools outside a run
  (L13 knowledge sync).
- Discovery through the official registry, scoping (workspace / agent / project), import of
  Claude, Codex and Cursor configurations, and the `McpServer` view type.

Does not cover: the integration catalogue, accounts and multi-account routing (L16, which calls the
OAuth engine defined here); risk classes and approval decisions (L09); how tool definitions are
placed in the prompt (L07); the tool-call lifecycle and outcome-unknown handling (L08 §4.1, L06
§6.2); the CLI runtimes' own MCP handling (L05 — they receive only the `koda` bridge, R7, §5.9);
the remote-core run bundle (L24b).

Screens served: Integrations page "On this computer" and "Remote MCP servers" sections, MCP server
rows and `⋯` menu (Start, Stop, View log, Remove), "Add MCP server" dialog with "Test connection",
the log dialog, chat `form` blocks raised by servers, the "needs you" inbox items for consent.

## 2. Data model

All tables live in `koda.db` (L02). Times are UTC ms. JSON columns are `TEXT CHECK(json_valid(x))`.

### 2.1 `mcp_servers`

| Column                       | Type    | Null | Default       | Notes                                                                                                  |
| ---------------------------- | ------- | ---- | ------------- | ------------------------------------------------------------------------------------------------------ |
| `id`                         | TEXT PK | no   |               | `mcp_<ulid>`                                                                                           |
| `name`                       | TEXT    | no   |               | `^[a-z0-9][a-z0-9_-]{0,39}$`; unique per (`scope_kind`, `scope_id`)                                    |
| `transport`                  | TEXT    | no   |               | `stdio` \| `http`                                                                                      |
| `origin`                     | TEXT    | no   | `'user'`      | `user` \| `registry` \| `import` \| `integration`                                                      |
| `integration_account_id`     | TEXT    | yes  |               | FK `integration_accounts.id` ON DELETE CASCADE (L16); set only when `origin='integration'`             |
| `scope_kind`                 | TEXT    | no   | `'workspace'` | `workspace` \| `agent` \| `project`                                                                    |
| `scope_id`                   | TEXT    | yes  |               | `agt_…` or `rep_…`; null for workspace                                                                 |
| `host_id`                    | TEXT    | yes  |               | `hst_…` for stdio servers that run on a remote host; null = local                                      |
| `launch_kind`                | TEXT    | yes  |               | stdio only: `npm` \| `pypi` \| `oci` \| `binary`                                                       |
| `package_name`               | TEXT    | yes  |               | npm / PyPI name or OCI image repository                                                                |
| `package_version`            | TEXT    | yes  |               | exact version; never a range or `latest`                                                               |
| `package_integrity`          | TEXT    | yes  |               | npm `sha512-…` of the top package, OCI `sha256:` digest, `binary` file sha256                          |
| `lock_hash`                  | TEXT    | yes  |               | npm/pypi: sha256 of the lock produced at review (§5.1); part of `config_hash`                          |
| `lock_dependency_count`      | INTEGER | yes  |               | number of locked dependencies excluding the selected package and npm project root (R2184)              |
| `lock_blob_id`               | TEXT    | yes  |               | the lock file itself (npm `package-lock.json`, pypi hashed requirements), used by reinstall            |
| `file_hashes_json`           | TEXT    | no   | `'[]'`        | `[{ path, sha256 }]` for every argv entry that is an existing file (§5.1); part of `config_hash`       |
| `command`                    | TEXT    | yes  |               | stdio `binary` only: absolute path, resolved at save time                                              |
| `args_json`                  | TEXT    | no   | `'[]'`        | argv after the command/package; each entry a string or `{ ref: 'secret://sec_…' }` (§5.12 secret rule) |
| `cwd`                        | TEXT    | yes  |               | absolute; null = server data dir in the MCP root (§5.3)                                                |
| `env_json`                   | TEXT    | no   | `'[]'`        | `[{ key, ref }]`, `ref` = `secret://sec_…` (L03); never a value                                        |
| `url`                        | TEXT    | yes  |               | http only; `https:` (or `http:` on loopback); when the URL carries a secret, only its origin           |
| `url_ref`                    | TEXT    | yes  |               | `secret://…` holding the full URL when it carries a secret (userinfo, path or query; §5.12)            |
| `url_missing`                | INTEGER | no   | 0             | Imported HTTP endpoint missing its secret path or query. Blocks enablement until replaced.             |
| `oauth_allowed_origins_json` | TEXT    | no   | `'[]'`        | AS origins the user confirmed despite the address or port rule (§5.8); part of `config_hash`           |
| `app_origins_json`           | TEXT    | no   | `'[]'`        | User-approved MCP App origins for this server, covered by `config_hash` (R557)                         |
| `headers_json`               | TEXT    | no   | `'[]'`        | `[{ name, ref }]` static auth headers held as secret refs                                              |
| `auth_kind`                  | TEXT    | no   | `'none'`      | `none` \| `oauth` \| `headers`                                                                         |
| `sandbox`                    | INTEGER | no   | 0             | 1 = run under sandbox-runtime (§5.4)                                                                   |
| `sandbox_hosts_json`         | TEXT    | no   | `'[]'`        | egress allow-list when sandboxed                                                                       |
| `run_install_scripts`        | INTEGER | no   | 0             | npm lifecycle scripts allowed                                                                          |
| `enabled`                    | INTEGER | no   | 0             | user switch; imported and new servers start at 0                                                       |
| `config_hash`                | TEXT    | no   |               | sha256 of the canonical launch config (§5.2)                                                           |
| `consented_hash`             | TEXT    | yes  |               | `config_hash` the user approved; mismatch = needs consent                                              |
| `auto_accept_tool_changes`   | INTEGER | no   | 0             | §5.6; 1 when `origin='integration'` (L16 §5.5)                                                         |
| `call_timeout_ms`            | INTEGER | no   | 120000        | range 5 000 – 1 800 000                                                                                |
| `concurrency`                | INTEGER | no   | 8             | Per-server call limit, from 1 through 32 (§5.14)                                                       |
| `idle_stop_ms`               | INTEGER | no   | 900000        | 0 = never; range 60 000 – 7 200 000                                                                    |
| `registry_ref`               | TEXT    | yes  |               | registry server name + version it came from                                                            |
| `import_source`              | TEXT    | yes  |               | `claude-user` \| `claude-project` \| `claude-desktop` \| `codex` \| `cursor-user` \| `cursor-project`  |
| `created_at` / `updated_at`  | INTEGER | no   |               |                                                                                                        |

Indexes: `UNIQUE(scope_kind, IFNULL(scope_id,''), name)`, `(integration_account_id)`, `(enabled)`.

### 2.2 `mcp_tools`

| Column                                     | Type    | Null     | Notes                                                                |
| ------------------------------------------ | ------- | -------- | -------------------------------------------------------------------- |
| `server_id`                                | TEXT    | no       | FK `mcp_servers.id` ON DELETE CASCADE                                |
| `name`                                     | TEXT    | no       | server's tool name; PK (`server_id`, `name`)                         |
| `exposed_name`                             | TEXT    | no       | namespaced name (§5.5); UNIQUE per `server_id`                       |
| `title` / `description`                    | TEXT    | yes      | as served, stored verbatim (untrusted)                               |
| `input_schema_json` / `output_schema_json` | TEXT    | no / yes |                                                                      |
| `annotations_json`                         | TEXT    | yes      | `readOnlyHint`, `destructiveHint`, `openWorldHint`, `idempotentHint` |
| `def_hash`                                 | TEXT    | no       | sha256 of the canonical definition (§5.6)                            |
| `approved_hash`                            | TEXT    | yes      | hash the user approved; null = never approved                        |
| `approved_definition_json`                 | TEXT    | yes      | Last approved canonical definition for the review diff (R556)        |
| `rejected_hash`                            | TEXT    | yes      | hash the user rejected (§4.3); null = never rejected                 |
| `state`                                    | TEXT    | no       | `pending` \| `approved` \| `changed` \| `rejected` \| `removed`      |
| `user_enabled`                             | INTEGER | no       | default 1; per-tool switch                                           |
| `risk_json`                                | TEXT    | no       | manual raises, added to classes recomputed per §5.7                  |
| `ui_resource_uri`                          | TEXT    | yes      | MCP Apps `ui://` resource linked to the tool                         |
| `ui_json`                                  | TEXT    | yes      | Canonical UI metadata included in the definition hash                |
| `token_estimate`                           | INTEGER | no       | Deferred definition estimate, refreshed on definition changes        |
| `seen_at`                                  | INTEGER | no       | last `tools/list` that returned it                                   |

A server can only be enabled while its consent matches the current hash.
A missing secret is represented by an unset field at its original position,
never an empty credential. The server's secret URL is stored by origin only.
An imported URL awaiting a value cannot be enabled or have a secret reference yet.
Detached copies drop credential bindings and origin approvals. Validate package
selectors, lock ids and paths before rebuilding a disabled review. Re-consent
is mandatory, even when the recomputed digest equals the old one (R1313).
The lock file is an internal blob with owner `mcp_lock` and the exact server id.
Review stages the bytes under the ordinary zero-reference grace period. Only the
server write transaction binds them. Failure leaves no provisional owner, even when
the same package was reviewed twice. Replay checks ownership, the 16 MiB limit
and the content digest before returning bytes (R1310).
Reconciliation checks both ids and never grants RPC read access through this owner.
Refresh and revocation endpoints must be checked against their original grant binding
after restart. Never redirect credentials using an unverified database value (R731).
The definition review keeps its approved snapshot separately from the latest
candidate (R556, R574).

Index `(server_id, state)`. Rows with `state='removed'` are kept 30 days for audit, then deleted.

### 2.3 OAuth tables

`mcp_oauth_clients` — one client registration. Which servers may use it is bounded by §5.8
(catalogue clients only for the resources the catalogue binds to that issuer; DCR registrations
only for the server origin they were created for).

| Column                          | Type    | Null | Notes                                                                                           |
| ------------------------------- | ------- | ---- | ----------------------------------------------------------------------------------------------- |
| `id`                            | TEXT PK | no   | `oac_<ulid>`                                                                                    |
| `issuer`                        | TEXT    | no   | AS `issuer` from metadata (equal to the discovery issuer, §5.8)                                 |
| `method`                        | TEXT    | no   | `cimd` \| `preregistered` \| `dcr` \| `byo`                                                     |
| `client_id`                     | TEXT    | no   | CIMD URL, catalogue id, DCR-issued id or user's id                                              |
| `bound_origin`                  | TEXT    | yes  | `dcr` and `byo`: the MCP server origin the registration is for; null for `cimd`/`preregistered` |
| `client_secret_ref`             | TEXT    | yes  | `secret://…`; only `byo` confidential clients                                                   |
| `registration_access_token_ref` | TEXT    | yes  | vault record of a DCR client: RFC 7592 token and, when the AS issued one, the ref of its secret |
| `registration_client_uri`       | TEXT    | yes  | RFC 7592 management URI                                                                         |
| `redirect_uris_json`            | TEXT    | no   | as registered (the fixed loopback URIs of §5.8, or one ephemeral URI for a per-flow DCR)        |
| `created_at`                    | INTEGER | no   |                                                                                                 |

`UNIQUE(issuer, method, client_id, IFNULL(bound_origin,''))`.

`mcp_oauth_grants` — one row per (server, account) token set.

| Column                                   | Type    | Null     | Notes                                                                             |
| ---------------------------------------- | ------- | -------- | --------------------------------------------------------------------------------- |
| `id`                                     | TEXT PK | no       | `ogr_<ulid>`                                                                      |
| `server_id`                              | TEXT    | yes      | FK `mcp_servers`, for user-added HTTP servers                                     |
| `integration_account_id`                 | TEXT    | yes      | FK, for integrations (L16); exactly one of the two is set                         |
| `client_id`                              | TEXT    | no       | FK `mcp_oauth_clients.id`                                                         |
| `resource`                               | TEXT    | no       | canonical resource URI sent as `resource`                                         |
| `issuer`                                 | TEXT    | no       |                                                                                   |
| `access_token_ref` / `refresh_token_ref` | TEXT    | no / yes | vault refs                                                                        |
| `token_type`                             | TEXT    | no       | `Bearer` (others refused)                                                         |
| `endpoint_metadata_ref`                  | TEXT    | yes      | Vault record of approved endpoints bound to the owner, resource and issuer (R731) |
| `scope`                                  | TEXT    | yes      | space-separated scopes actually granted                                           |
| `expires_at`                             | INTEGER | yes      | null = server gave no `expires_in`                                                |
| `status`                                 | TEXT    | no       | `valid` \| `refreshing` \| `expired` \| `revoked`                                 |
| `updated_at`                             | INTEGER | no       |                                                                                   |

### 2.4 Other tables

- `mcp_registry_cache(server_name TEXT, version TEXT, payload_json TEXT, fetched_at INTEGER,
PRIMARY KEY(server_name, version))` — the registry listing, refreshed per §5.10.
- `mcp_elicitations(id TEXT PK 'eli_', server_id, session_id, run_id, mode TEXT 'form'|'url',
schema_json, state TEXT, created_at, answered_at)` — `session_id` and `run_id` are null for an
  elicitation raised with no live run (answered `cancel` at once, §4.5); the content of answers is
  not stored; the session log keeps only `submitted: true` and non-secret fields (§5.11).
- Server logs are files, not rows: `userData/logs/mcp/<server_id>.log`, ring of 3 × 1 MiB, lines
  redacted by L03 before write.
- **MCP root**: installed packages, server data dirs and server temp dirs live outside the data
  directory, so a sandboxed server can read its own code while the data directory stays denied
  (§5.4): macOS `~/Library/Application Support/Koda MCP/`, Linux `$XDG_DATA_HOME/koda-mcp/`
  (default `~/.local/share/koda-mcp/`), Windows `%LOCALAPPDATA%\Koda MCP\`. Layout:
  `pkgs/<kind>/<name>@<version>/`, `data/<server_id>/`, `tmp/<server_id>/` (emptied at each start).
  Each data directory uses its own child named by the SHA-256 of the canonical
  data directory path under the platform base above. This child is the MCP root
  throughout this document. A wipe never deletes the shared parent (R1312).
  What the system gives (`~`, `$XDG_DATA_HOME`, `%LOCALAPPDATA%`) may be behind a link, so it gets
  its real name first. A link at the shared parent or below is refused (R5271).
  Directories are created 0700. The root is listed in L02's directory table and removed by wipe.
- Process ids of running stdio servers go in the L01 child-process table (reaped at boot).

`McpServer` (view) is assembled from `mcp_servers` + runtime state + `mcp_tools` (§9).

## 3. Contract

Bind setup forms to the requesting desktop and the MCP target. For an update, bind
to the server id. For confidential client setup, use the active flow id. Check every
environment, header, URL and positional reference before resolving values (R741).

The 0.6.0 boundary uses the common L01 command envelope, paged queries and sequenced stream
frames. Each new or replaced private argument, environment entry or header takes a Secure Form
handle, as does a private URL. An omitted handle on an existing private slot keeps it bound to
that slot. No view echoes the handle. The tool preview may expose redacted input and output
schemas and the previous reviewed version. The import decision includes optional `secretArgs`
indices so the user may mark additional positions before apply. Registry results carry `ageMs`.
Management uses device scope `manage`. Resources, prompts, elicitation and app invocations require
`chat`, while inventory, discovery and redacted logs require `read`. Local-only operations keep
that restriction for every device scope. See R575–R576.

Principal rules: anything that makes Koda execute a new command, change what a server can reach or
reveal a credential is `local-only`. Starting an already-consented server is `remote-allowed`. A
`device:` principal calling a `local-only` procedure gets `rpc.forbidden` with
`params.reason = 'local_only'` (L01 §5.9, R33).

**Draft secrets (R554).** Each secret argument, environment value, header value and secret
URL is supplied by a field-specific `secretFormId` claimed once through L03 by the owning
client. The public draft carries no raw secret or vault ref. Preserve argument positions.
On update an omitted replacement retains that field only, never a value from another
server or slot. Reject detected secret literals before persistence or echo. An import
reads values inside the Core (§5.12). Views carry only masked positions and presence.
Preflight does not spend a form needed at confirmation or put it in a preview or log.

### 3.1 Queries

| Name                 | Input                                         | Output                                                                                                                                                                         | Principal                                   | Errors                                          |
| -------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------- | ----------------------------------------------- |
| `mcp.listServers`    | `{ scope?: {kind, id?}, cursor?, limit≤100 }` | page of `McpServer`                                                                                                                                                            | remote-allowed                              | —                                               |
| `mcp.getServer`      | `{ id }`                                      | `McpServer` + `config` (args with each secret arg as `•••`, env keys with `set: boolean`, url with a secret URL as its origin + `•••`, sandbox); never a ref or a secret value | remote-allowed                              | `mcp.not_found`                                 |
| `mcp.listTools`      | `{ serverId }`                                | `{ tools: McpToolView[], toolsHash }` (name, exposedName, title, description, state, enabled, risk, changedFields?)                                                            | remote-allowed                              | `mcp.not_found`                                 |
| `mcp.listResources`  | `{ serverId, cursor? }`                       | page of `{ uri, name, mimeType, size? }`                                                                                                                                       | remote-allowed                              | `mcp.not_running`, `mcp.auth_required`          |
| `mcp.listPrompts`    | `{ serverId }`                                | `{ name, title, arguments[] }[]`                                                                                                                                               | remote-allowed                              | same                                            |
| `mcp.searchRegistry` | `{ query, cursor? }`                          | page of `RegistryEntry` (§5.10)                                                                                                                                                | remote-allowed                              | `mcp.registry_unreachable`                      |
| `mcp.scanImports`    | `{}`                                          | `ImportCandidate[]` (§5.12)                                                                                                                                                    | local-only                                  | `mcp.import_parse_failed` (per file, non-fatal) |
| `mcp.listRuntimes`   | `{}`                                          | `{ kind, source: 'system' \| 'managed' \| 'none', version?, path?, pinned }[]` (§5.17)                                                                                         | remote-allowed                              | —                                               |
| `mcp.appAvailable`   | `{ frameToken }`                              | `{ available }`                                                                                                                                                                | local desktop or a device with scope `chat` | —                                               |

### 3.2 Commands

| Name                                     | Input                                                                                                                                                                                                                                    | Output                                                                                                                                                                               | Principal                                               | Errors                                                                                         |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `mcp.createServer`                       | `McpServerDraft` (name, transport, scope, launch, args, env, url, headers, sandbox, appOrigins)                                                                                                                                          | `McpServer` (disabled, needs consent)                                                                                                                                                | local-only                                              | `mcp.name_taken`, `mcp.invalid_config`                                                         |
| `mcp.updateServer`                       | `{ id, patch, expectedConfigHash? }` (`patch`: each field of the draft, optional; `cwd` and `hostId` also `null`, which is the usual folder and this computer; write-only values retained on omission, §5.2; a new `hostId` as in §5.15) | `McpServer`                                                                                                                                                                          | local-only                                              | as above, `mcp.hash_stale`                                                                     |
| `mcp.removeServer`                       | `{ id }`                                                                                                                                                                                                                                 | `{ ok }` — stops, revokes grants (§5.8), deletes secrets                                                                                                                             | local-only                                              | `mcp.not_found`                                                                                |
| `mcp.consent`                            | `{ id, configHash }` (for stdio npm/pypi the review install of §5.1 has run and its `lock_hash` is in the hash)                                                                                                                          | `McpServer`                                                                                                                                                                          | local-only                                              | `mcp.hash_stale`, `mcp.install_failed`                                                         |
| `mcp.previewTools`                       | `{ id }` (consented server)                                                                                                                                                                                                              | `{ tools: McpToolView[], toolsHash }` — one start + `tools/list` (§4.1)                                                                                                              | local-only                                              | `mcp.consent_required`, `mcp.auth_required`, start errors as `mcp.start`                       |
| `mcp.setEnabled`                         | `{ id, enabled, toolsHash? }` (`toolsHash` required when enabling)                                                                                                                                                                       | `McpServer`; enabling approves exactly the previewed tools                                                                                                                           | enabling: local-only; disabling: remote-allowed         | `mcp.consent_required`, `mcp.hash_stale` (tool list changed since the preview)                 |
| `mcp.start` / `mcp.stop` / `mcp.restart` | `{ id }`                                                                                                                                                                                                                                 | `McpServer`                                                                                                                                                                          | remote-allowed                                          | `mcp.consent_required`, `mcp.runtime_missing`, `mcp.spawn_failed`, `mcp.initialize_timeout`    |
| `mcp.testDraft`                          | `{ draft, confirmedHash? }`                                                                                                                                                                                                              | `{ needsConsent: true, consentSummary, configHash } \| { ok: true, tools: {name, description}[], latencyMs, protocolVersion } \| { ok: false, error: KodaError, logTail: string[] }` | local-only                                              | — (failure is the result; `logTail` has the last 20 lines of the server's error output, R5667) |
| `mcp.reviewTools`                        | `{ serverId, toolsHash, approve: string[], reject: string[], raise?: { name, classes }[] }`                                                                                                                                              | `{ tools: McpToolView[], toolsHash }`                                                                                                                                                | local-only                                              | `mcp.hash_stale`                                                                               |
| `mcp.setToolEnabled`                     | `{ serverId, name, enabled }`                                                                                                                                                                                                            | `McpToolView`                                                                                                                                                                        | remote-allowed when disabling; local-only when enabling |                                                                                                |
| `mcp.startAuth`                          | `{ serverId }` or `{ accountDraft }` (L16)                                                                                                                                                                                               | `{ flowId }`                                                                                                                                                                         | local-only                                              | `mcp.oauth_*` (§6)                                                                             |
| `mcp.confirmAuthIssuer`                  | `{ flowId }` (answers the `confirming-issuer` step, §4.4)                                                                                                                                                                                | `{ ok }`                                                                                                                                                                             | local-only                                              | `mcp.oauth_flow_not_found`                                                                     |
| `mcp.provideAuthClient`                  | `{ flowId, clientId, secretFormId? }` in `needs-client`                                                                                                                                                                                  | `{ ok }`                                                                                                                                                                             | local-only                                              | `mcp.oauth_flow_not_found`                                                                     |
| `mcp.cancelAuth`                         | `{ flowId }`                                                                                                                                                                                                                             | `{ ok }`                                                                                                                                                                             | local-only                                              |                                                                                                |
| `mcp.readResource`                       | `{ serverId, uri, sessionId? }`                                                                                                                                                                                                          | `{ blobId?, text?, mimeType, upload? }` (attach using the L14 receipt for the requested session)                                                                                     | remote-allowed                                          | `mcp.resource_too_large`                                                                       |
| `mcp.getPrompt`                          | `{ serverId, name, args }`                                                                                                                                                                                                               | `{ messages }` inserted into the composer                                                                                                                                            | remote-allowed                                          |                                                                                                |
| `mcp.applyImport`                        | `{ candidates: { id, include: boolean, importSecrets: boolean, pinVersion?: string }[] }`                                                                                                                                                | `McpServer[]` (all disabled)                                                                                                                                                         | local-only                                              | —                                                                                              |
| `mcp.respondElicitation`                 | `{ id, action: 'accept'\|'decline'\|'cancel', values? }`                                                                                                                                                                                 | `{ ok }`                                                                                                                                                                             | remote-allowed                                          | `mcp.elicitation_expired`                                                                      |
| `mcp.appToolCall`                        | `{ frameToken, tool, args, gestureToken }` (from an MCP App frame, §5.13)                                                                                                                                                                | tool result                                                                                                                                                                          | local-desktop; a `device:` with scope `chat` (§5.13)    | `mcp.app_disabled`, `mcp.app_tool_foreign`, `mcp.app_gesture_required`, `guardrail.*`          |
| `mcp.installRuntime`                     | `{ kind: 'node' \| 'uv' }` (after the consent dialog, §5.17)                                                                                                                                                                             | `{ jobId }`; progress on `mcp.runtimeJob`                                                                                                                                            | local-only                                              | `mcp.runtime_download_failed`, `mcp.runtime_verify_failed`                                     |
| `mcp.removeRuntime`                      | `{ kind }`                                                                                                                                                                                                                               | `{ ok, stoppedServers: string[] }`                                                                                                                                                   | local-only                                              | —                                                                                              |

### 3.3 Streams

| Name             | Input                  | Items                                                                                                | Principal      |
| ---------------- | ---------------------- | ---------------------------------------------------------------------------------------------------- | -------------- |
| `mcp.logs`       | `{ serverId, after? }` | `{ seq, at, level: 'info'\|'warn'\|'error', source: 'koda'\|'stderr'\|'protocol', text }` (redacted) | remote-allowed |
| `mcp.authFlow`   | `{ flowId }`           | `{ state }` per §4.4                                                                                 | local-only     |
| `mcp.runtimeJob` | `{ jobId }`            | `{ step: 'download' \| 'verify' \| 'unpack' \| 'check', pct, done, error? }` (§5.17)                 | local-only     |

### 3.4 Events

Every command bumps the change feed on topic `mcp`. Persisted events (catalogued in L18 §2.6):
`mcp.server_failed` (crash loop, `{ serverId, code }`, inbox), `mcp.tools_changed`
(`{ serverId, added, changed, removed }` with nonnegative counts, inbox), `mcp.auth_required` (`{ serverId?,
integrationAccountId? }`, inbox and L16), `mcp.runtime_failed` (`{ kind, code }`, inbox; §5.17). Bus-only (not persisted): `mcp.server_added`,
`mcp.server_started`, `mcp.server_stopped`, `mcp.consent_required`, `mcp.auth_completed`,
`mcp.runtime_installed`,
`mcp.elicitation_requested` (the run's `run.waiting` carries the inbox item, L06).

Agent deletion removes scoped servers through the normal removal path before
`agent.deleted` is committed (L10 §5.4, R2190). Check the agent on create,
edit and launch. A missing or deleting agent cannot receive a server or
release one into another scope. Recheck ownership at commit and after startup.

Consumed: `repo.removed` (L20; delete
project-scoped servers), `integration.account_removed` (L16), `host.disconnected` /
`host.connected` (L24b; stop host servers and mark them `host-offline`, restart on demand, §6), the
L09 kill switch (stop all servers).

## 4. State machines

### 4.1 Server configuration

The web simulator uses fixture descriptors, a hash-bound preview lease and a per-client authorization flow (R1070). The preview lists the tool names separately from their untrusted descriptions, which may repeat those names. Verify each reviewed tool after approval (R771). Redacted configuration, imports, progress and log cursors are local to one mock instance. An unknown app frame or elicitation cannot authorize an action.

| State                   | Event                                             | Next                                  | Who                   |
| ----------------------- | ------------------------------------------------- | ------------------------------------- | --------------------- |
| —                       | create / import / registry install                | `needs-consent` (enabled = 0)         | local-desktop         |
| `needs-consent`         | `mcp.consent` with current hash                   | `consented`                           | local-desktop         |
| `consented`             | `previewTools` (one start + `tools/list`)         | `consented` (preview held 10 min)     | local-desktop         |
| `consented`             | `setEnabled(true)` with the preview's `toolsHash` | `enabled`; previewed tools `approved` | local-desktop         |
| `enabled`               | `setEnabled(false)`                               | `consented`                           | local-desktop, device |
| `enabled` / `consented` | update that changes `config_hash`                 | `needs-consent` (process stopped)     | local-desktop         |
| `enabled` / `consented` | update that keeps `config_hash` (name, timeouts)  | same                                  | local-desktop         |
| any                     | remove                                            | deleted                               | local-desktop         |

`config_hash` covers: transport, launch kind, package name/version/integrity, `lock_hash`,
`file_hashes_json`, command, args (a secret arg by its position, not its value), cwd, env keys
(not values), url origin + path (a secret URL by its origin only), header names, sandbox flag and
hosts, `run_install_scripts`, `oauth_allowed_origins_json`, the server’s approved MCP App origins (`appOrigins`), host id. Changing a secret value does
not need consent.

Bootstrap: no process starts before consent, and `mcp_tools` is empty for a server that never ran,
so enabling is the first start. The enable dialog calls `mcp.previewTools`, shows the returned tool
list (names, descriptions, derived risk classes) and enables with its `toolsHash`; those tools are
approved in the same step. `setEnabled(true)` without a current preview fails with
`mcp.hash_stale`. Integration servers (L16) are previewed by the connect flow the same way.
Bind the preview to its desktop client and exact live peer for up to ten minutes. A change
notification, stop, replacement or disconnect invalidates that lease. Do not list again
when accepting a current preview. Refresh live tools directly from the server. A repeated
cursor, an oversized response or a credential-bearing definition fails closed (R739).

### 4.2 Runtime (per server, per execution target, per account for integration servers)

The desktop and headless router use the same per-Core server, tool, OAuth, account and
app services. Advertise all 55 connection procedures at version 0.6. Apply the transport's
access and secure form rules on each call. Reuse the same signed inventory for the agent
editor, discovery and execution. An app supplies its producing server as an additional
restriction on lookup and approval replay. Consume the session and client identity from
the authenticated call. End app operations and sign-in waits before closing the database.
See R782–R783 and ADR 0110.

Use one supervised process and dialer per connection attempt. Release the final session lease before starting its idle timer. A stop that fails is written to the server's log and does not keep the server from a new start (R5753). Close on shutdown, failed handshake or configuration change. Authorize one draft only, without persisting consent. Delegate draft tool discovery to the protocol layer and stop immediately afterward. (R594).

| State             | Event                                                                                 | Next                                             |
| ----------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `stopped`         | start (explicit or first use by a session)                                            | `installing` if package missing, else `starting` |
| `installing`      | install ok / fail                                                                     | `starting` / `failed`                            |
| `starting`        | `initialize` ok + `tools/list` done                                                   | `ready`                                          |
| `starting`        | spawn error, exit, or no `initialize` in 30 s (60 s on the first start after install) | `backoff`                                        |
| `starting` (http) | 401 / `WWW-Authenticate`                                                              | `needs-auth`                                     |
| `ready`           | idle for `idle_stop_ms`                                                               | `stopped`                                        |
| `ready`           | process exit, 3 missed pings with no call open, transport error                       | `backoff`                                        |
| `ready`           | stop / disable / config change / kill switch                                          | `stopping` → `stopped`                           |
| `backoff`         | timer fires                                                                           | `starting`                                       |
| `backoff`         | 5th failure within 10 min                                                             | `failed` (event `mcp.server_failed`, inbox item) |
| `needs-auth`      | auth flow completes                                                                   | `starting`                                       |
| `failed`          | start / restart (user)                                                                | `starting` (failure counter reset)               |

A server that does one thing at a time answers no ping while it works on a call. A missed ping counts
only when no call is open. The call has its own time limit, and a dead server misses its pings after
it (R5859).

Keep the attempt reserved until its child exits and cleanup completes. A second stop
or shutdown joins that work. Reject new leases while stopping. Treat an unexpected
SDK close as failure of that attempt even if the child is still alive. Count a
concurrent exit only once. Apply the same retry policy to local OS spawn failures
while preserving distinct guardrail and consent errors (R2150).

Watch the peer from the end of the handshake through initial discovery. If it
closes before publication, reject the start without emitting `mcp.server_started`.
Drain the child before retrying once for that loss. An explicit stop cancels
the attempt without retry (R2290).

The first successful spawn from each local package installation gets 60 s to
initialize, including a preview. Reusing the verified installation gets 30 s
even if the first handshake failed. A reinstall starts a new allowance (R2291).

Backoff delays: 1 s, 2 s, 4 s, 8 s, then 60 s cap, each ±20 % jitter. Stop sends MCP shutdown
(close stdin), waits 3 s, SIGTERM to the process group, 2 s, SIGKILL (Windows: Job Object
terminate).

### 4.3 Tool definition

An account identity check is a connection operation on the provisional
peer. Invoke only the exact no-argument tool chosen by the reviewed
catalogue binding if the server advertises it. Reject ambiguous, failed,
oversized and secret-bearing replies before account matching. Discovery
grants no agent authority (R768).

R765. Resolve active definitions from enabled, consented servers and
recompute their hashes and risk from the stored snapshots. Apply session
scope, account grants and visibility before offering the result. Discovery
and indexing open no connection. Rebuild each affected catalogue index
after account adoption or removal and at startup, validating the snapshot
again in the signed writer. Preserve explicit user overrides on upsert.

L16 stages tool discovery using the same peer as the identity probe.
Only the filtered initial definitions permitted at adoption receive
approval. Save tool reviews, changes and account in one transaction.
The signed projection is refreshed on live discovery. Authorization
always reads the current review and grants, including during a cache
miss (R759).

| State      | Event                                                                                              | Next                                         | Exposed to agents |
| ---------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------- | ----------------- |
| —          | first seen in the enable preview, enabled with its `toolsHash`                                     | `approved`                                   | yes               |
| —          | first seen after enabling                                                                          | `pending`                                    | no                |
| `pending`  | review approve / reject                                                                            | `approved` / `rejected`                      | yes / no          |
| `approved` | `def_hash` differs from `approved_hash`, derived risk classes grow or `auto_accept_tool_changes=0` | `changed`                                    | no                |
| `approved` | `def_hash` differs, classes do not grow, `auto_accept_tool_changes=1`                              | `approved` (new hash recorded, event logged) | yes               |
| `changed`  | review approve / reject                                                                            | `approved` / `rejected`                      | yes / no          |
| any        | absent from `tools/list`                                                                           | `removed`                                    | no                |
| `removed`  | reappears with same hash as `approved_hash`                                                        | `approved`                                   | yes               |
| `removed`  | reappears with another hash                                                                        | `pending`                                    | no                |
| `changed`  | `def_hash` equals `approved_hash` again (the server serves the approved definition)                | `approved`                                   | yes               |
| `rejected` | `def_hash` equals `rejected_hash`                                                                  | `rejected`                                   | no                |
| `rejected` | `def_hash` differs from the rejected hash                                                          | `pending`                                    | no                |
| `removed`  | reappears with the hash it was rejected at (`rejected_hash`)                                       | `rejected`                                   | no                |

Resolve an exact rejection before consulting an earlier approval. A changed definition
cannot become approved by repeating its new hash or by disappearing. An auto-accept
comparison honors the bundled read-only declaration only for the annotation-derived
`write` class. Explicit raises remain in force. It starts from an approved predecessor and compares the derived classes
before any removable override. Hash the complete ordered list of original names
and definition hashes. Fail the comparison on ambiguity after normalization (R735).

A review rejection stores the rejected definition's `def_hash` in `rejected_hash`, so a server that
flaps between definitions is never asked twice about the same one.

### 4.4 OAuth flow (`mcp.authFlow`)

| State               | Event                                                                                                                                  | Next                                                                                                        |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `discovering`       | PRM + AS metadata fetched and validated (incl. `issuer` equality, §5.8)                                                                | `registering`, or `confirming-issuer` for a user-added server whose issuer is on another registrable domain |
| `discovering`       | a discovery or endpoint URL fails the guard's address rule, port rule or both, and no other rule (§5.8 "Private authorization server") | `confirming-issuer` with `reason = 'private_origin'`, before any request to that origin                     |
| `discovering`       | validation fails                                                                                                                       | `failed` (terminal, error code)                                                                             |
| `confirming-issuer` | `mcp.confirmAuthIssuer`                                                                                                                | `registering` (or back to `discovering` for a `private_origin` confirmation, which records the origin)      |
| `confirming-issuer` | cancel / 10 min                                                                                                                        | `cancelled` / `timed-out` (terminal)                                                                        |
| `registering`       | client available (§5.8 order) and a loopback port bound                                                                                | `awaiting-browser`                                                                                          |
| `registering`       | no method available                                                                                                                    | `needs-client` (UI asks for a BYO client id) → `registering`                                                |
| `registering`       | none of the fixed ports is free and no per-flow DCR is possible                                                                        | `failed` (`mcp.oauth_ports_unavailable`)                                                                    |
| `awaiting-browser`  | request without a matching `state`                                                                                                     | `awaiting-browser` (answered 400, listener stays open)                                                      |
| `awaiting-browser`  | callback with valid `state` and `iss`                                                                                                  | `exchanging` (listener closed)                                                                              |
| `awaiting-browser`  | `error=access_denied` with valid `state` / 10 min timeout / cancel                                                                     | `denied` / `timed-out` / `cancelled` (terminal)                                                             |
| `exchanging`        | token response valid (§5.8)                                                                                                            | `completed` (terminal)                                                                                      |
| `exchanging`        | invalid response                                                                                                                       | `failed` (terminal, error code)                                                                             |

Grant status: `valid` → (`expires_at` − 5 min or a 401) → `refreshing` → `valid` | `expired`;
`revoked` on removal. `expired` raises `mcp.auth_required` (inbox "needs you"). The Core binds each issued request header object to the grant generation in memory.
A terminal 401 expires that generation only while it still owns the resource.
A valid insufficient-scope challenge leaves the existing grant usable at its
current scope. The server row asks for authorization when a consented OAuth
endpoint has no usable grant, even if the physical session is running (R774).
A grant found
`refreshing` at boot (the Core stopped mid-refresh) returns to `valid` and is refreshed on its next
use (§6).

### 4.5 Elicitation

`pending` → `accepted` | `declined` | `cancelled` (user) | `expired` (10 min, or run cancelled).
An elicitation raised with no live run to wait in (`callInternal`, `previewTools`, `mcp.testDraft`,
or an `mcp.appToolCall` whose run has ended) is answered `cancel` at once, stored as `expired`, and
the call returns `mcp.elicitation_expired`. The run of a CLI is a live run: a form or a sign-in that a server needs
for a call over the bridge is shown like any other (R5859). While an elicitation, a sign-in (`needs-auth` during a call) or a step-up is pending, the run is in
state `waiting_input` (L06; R5), not held. It never auto-answers, attended or unattended; expiry
answers the server with `cancel` and the tool call returns `mcp.elicitation_expired`.

The local terminal event can precede the server observing that cancellation
on its transport. The composed test verifies the peer's exact response
independently within the existing deadline (R2211).

**Sign-in during a model call (R1500).** After an unsuccessful OAuth refresh, a second
401 or a 403 insufficient-scope challenge, record a system `sign_in` input and a single inbox
decision linking to the affected server or account. Only an explicit local sign-in or reconnect
can start authorization. Keep challenge scopes in memory. Request their union with the verified
prior scopes and the reconnect scopes. Bind the attempt to the reviewed server configuration,
account identity, resource, grant generation and issuer. Recheck at publication and require the
requested scopes. For an account, the identity probe and adoption must commit before the wait
can succeed. A refresh alone cannot answer the request. The server review exposes explicit
sign-in after consent for an enabled OAuth server. A managed server links to its account for
reconnection. Its tool review offers neither standalone consent nor standalone sign-in.
A standalone account draft has no adoption step and cannot claim a reconnect wait (R1501).
An explicit reconnect through the account service binds authorization to the identity probe.

The call keeps its deadline for the server's own work. The time in which the person has the question
does not count, here and for a form, and each question expires after ten minutes (R5859). Cancellation,
expiry, a failed or replaced flow and process recovery grant nothing. Close the input with
the run transition, respecting Stop and pause. The original tool attempt returns
`mcp.auth_required` after sign-in. Never replay the failed operation automatically.

Bind reverse requests to the exact live peer and operation. Modern in-request
challenges use the active asynchronous request context. A legacy reverse request
may have no trustworthy correlation. Only one outstanding operation can then receive
a question. An ambiguous request is cancelled and never reaches a session.
A success response cannot override the local refusal. Expire a whole paginated
tool listing after 15 seconds, including callbacks and page changes (R746).

## 5. Rules and limits

### 5.1 stdio launch: no shell, pinned code

Use separate private install directories per review, compare npm registry integrity to the lock, and verify the original lock before replay. Run script-enabled installs only after consent. Keep installer credentials separate from the server environment. Execute OCI images by digest, with a read-only filesystem and a writable data mount. (R592).

A line on stdout that is no message of the protocol is passed over: some servers write their log
there. One message may have 64 MiB, which pictures need. A server that refuses a call with an error of
the protocol has answered it, so the model reads the text as a failed result and not
`mcp.not_running` (R5859).

Normalize npx and uvx exactly once before reviewing. Pin absolute binary and script paths as well as their contents. Resolve the reviewed Windows shim before execution and write each batch value in quotes that `cmd.exe` cannot leave. Reject ambiguous package selectors. (R590).

The managed process registry owns one process per attempt. Run the official MCP client
over bounded supervised pipes without the SDK launcher or its inherited environment.
All HTTP requests, including protocol probes, go through the guarded adapter. See
[ADR 0056](../../adr/0056-mcp-ownership.md) and [S3](../../research/spikes/S3-mcp.md).

1. `spawn(file, argv, { shell: false })`. The draft's command line is split by the UI into command
   and args; the Core never joins them into a string.
2. **Shell launches** (basename in `sh bash zsh fish dash ksh csh tcsh cmd cmd.exe powershell
powershell.exe pwsh pwsh.exe` with `-c`/`/c`/`-Command` after it) are marked "runs a shell". They
   can be enabled, but the consent step adds the statement `mcp.consent.runs_shell`: Koda pins the
   command text, not what the shell runs, so the code that runs can change without a new consent.
   The `binary` kind's argv-file hashing (§5.1 item 5) still pins any script file the command
   names. This mark is a usability aid, not a security control: it misses `node -e`, `python -c`,
   `env`, `npx` and any interpreter. The controls are consent on the exact config (§5.2), the
   pinned code below and the optional sandbox (§5.4). `mcp.shell_refused` is retired.
3. **Windows `.cmd`/`.bat` commands.** Node cannot spawn them with `shell: false`, so Koda resolves
   them instead of refusing them: an npm-generated shim (the `cmd-shim` format npm writes for
   `npx.cmd` and package bins) is parsed and replaced by the `node <script>` it wraps, recorded as
   the server's real command and hashed like any `binary`; any other batch file runs as
   `cmd.exe /e:on /v:off /d /s /c "…"` with each text in quotes, so no argument is parsed as cmd
   syntax: a quote is doubled, a `%` cannot begin the name of a variable, and an argument with a line
   break is `mcp.invalid_config` (the rule of L24b §5.30, R5353). The batch file is hashed into
   `file_hashes_json`. `mcp.shim_refused` is retired.
   One outer pair of quotes is for `/s`. Only a line that has exactly this form uses the verbatim
   option of Node. Every ordinary command retains its normal escaping and all launches still use
   `shell: false` (R753).
4. **Interpreter.** Koda never runs server code with Electron's own binary: the packaged build turns
   the `RunAsNode` fuse off (L29), so `ELECTRON_RUN_AS_NODE` does not exist. npm servers run on a
   `node` ≥ 20 with npm ≥ 9: the user's own when one is on `PATH` and new enough, else the managed
   runtime (§5.17) after consent. npm itself is invoked as `node <npm-cli.js>`, where `npm-cli.js`
   is resolved next to that `node` binary (`<prefix>/lib/node_modules/npm/bin/npm-cli.js`; Windows
   `<node dir>\node_modules\npm\bin\npm-cli.js`). PyPI servers use the user's `uv` ≥ 0.4 or the
   managed `uv` the same way.
5. Launch kinds. Install happens at **review time**, before consent, and never executes package
   code (no lifecycle scripts, wheels only); its lock becomes part of `config_hash`. A later
   reinstall (missing or corrupted package dir) reproduces exactly that lock.

| Kind     | Review install (into `<MCP root>/pkgs/<kind>/<name>@<version>/`)                                                                                                                                                                                                                                         | Reinstall                                                            | Run                                                                                   |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `npm`    | `node <npm-cli.js> install --prefix <dir> --ignore-scripts --no-audit --no-fund --no-update-notifier <name>@<version>` (npm ≥ 9); the registry `dist.integrity` of the top package must equal `package_integrity`; the resulting `package-lock.json` is stored (`lock_blob_id`) and hashed (`lock_hash`) | `npm ci --ignore-scripts` from the stored lock; lock hash re-checked | `node <bin path from package.json>` with the user's `node`                            |
| `pypi`   | `uv pip compile --generate-hashes --only-binary :all:` for `<name>==<version>` → hashed requirements (stored and hashed); `uv venv <dir>/.venv` and `uv pip install --require-hashes --only-binary :all: -r <reqs>` into it (user's `uv` ≥ 0.4)                                                          | same install from the stored requirements                            | `<dir>/.venv/bin/<entry>` (Windows `<dir>\.venv\Scripts\<entry>.exe`)                 |
| `oci`    | `docker pull <repo>@sha256:<digest>`                                                                                                                                                                                                                                                                     | same                                                                 | `docker run --rm -i --network <none\|bridge> -e <KEY>… <repo>@sha256:<digest> <args>` |
| `binary` | none; at review, sha256 of the command (`package_integrity`) and of every argv entry that is an existing file (`file_hashes_json`), so an interpreter binary pins its script too                                                                                                                         | —                                                                    | absolute path; any hash differing at start → `needs-consent`                          |

For `oci`, the run line carries one `-e <KEY>` (the name only) per `env_json` entry, so each
value is inherited by the container from the `docker`/`podman` client's environment (§5.3) and
never appears in argv. The image is always run by digest, and `--network none` is used unless
`sandbox_hosts_json` lists hosts. 6. No usable `node`/`uv` and no consented managed runtime → `mcp.runtime_missing` with the tool
name as param and the action "Install Node.js for Koda" (§5.17), never a silent download.
The `oci` kind uses `docker`, or `podman` when `docker` is absent (same arguments); with neither
→ `mcp.runtime_missing` (`docker`) with install links. Koda does not install a container engine
itself: it needs a system service and administrator rights, and Docker Desktop's licence terms
bind the installing organisation (vendor terms, R58). A failed review install → `mcp.install_failed` (log kept); an integrity or
lock mismatch is never retried. 7. Unpinned input (`npx -y pkg`, `pkg@latest`, `uvx pkg`, an image tag without digest) is resolved
once at review time to the current exact version and digest, shown to the user, and stored.
Koda never resolves a version at launch. 8. `run_install_scripts=1` removes `--ignore-scripts` (npm) and `--only-binary` (pypi); the review
install then executes package code, so the consent summary for it is shown **before** the
install, and the flag is part of the consent hash.

### 5.2 Consent

On an explicit transport change, keep shared settings such as name and scope.
Discard the previous transport's executable, directory, arguments, host,
sandbox, URL and credentials. Validate the replacement and renew review.
For an update on the same transport, omission retains the current setting
and `cwd: null` restores the per-server data directory (R2182).

The editor opens on a fresh detail, keeps its initial configuration hash during
status updates and refuses an edit if the configuration changes. Submit the
initial hash as `expectedConfigHash`. Under the server lock, reject a different
hash with `mcp.hash_stale` before preparing credentials or stopping the server.
Earlier callers can omit the precondition. The hash covers consent inputs only.
Keep environment, header, argument and URL secrets write-only. Omitting their
values retains the corresponding secret on the same transport (R2257).

An L16 sign-in stages one catalogue connection with an ephemeral credential
before adoption. The candidate peer closes before the transaction publishes
a server. Commit the reviewed server, package lock and tool rows with the
account and its credential owner. On reconnect keep the server ID, close
the previous lease and replay the current reviewed catalogue entry. A stale
endpoint or launch must fail before any account credential reaches it.
Only L16 can request the binding. Keep managed credentials out of server
configuration and require the catalogue package hash in addition to the
resolved dependency lock (R756).

Strip sensitive arguments before remote review. Cache a reviewed installation only when the lock and installation tree still match. Prevent reacquisition during revocation and stop outstanding drafts during shutdown. Apply the same private-field detection to previews, candidate scans and persistence. Match duplicates by launch identity rather than name. Store only known registry entry fields. (R596).

Compute consent from the normalized private record on each use, replacing secret values with their positions and keeping the reviewed origin. Mark absent imports explicitly. Secure Forms are claimed in the server transaction. Changes invalidate all live previews. Keep immutable scopes and authentication kinds in consent. (R593).

The same live client owns the preview, activation, tool revisions,
server-initiated questions and active session roots. Reject previews of
already enabled servers to preserve their working leases. The activation
response omits the edit configuration. L16 controls activation of its
account-managed peers. Reapply the shared-service filter at every refresh.
A stopped peer invalidates associated frame and question state (R757).

For a package, show the ecosystem and effective executable selector as well
as the package and exact version. Count locked entries during verification
and bind the count to the consent digest when present. An unknown count
on an earlier profile remains absent. Carry `lockedDependencies` and the
reviewed authorization server origins (`authOrigins`) in the masked summary
used for both draft tests and stored reviews (R2184, ADR 0119).
Display the count even when it is zero. Omit the field if the count was
never recorded. Docker labels abbreviate the digest to twelve hexadecimal
characters and retain the complete digest in the integrity field (R2188).

Consent shows: launch kind, package and exact version with the number of locked dependencies (or
absolute binary path + hash and the hashed argv files), args (a secret arg as `•••`), cwd, env
**keys**, sandbox state, host, and for HTTP the URL (a secret URL as its origin + `•••`), header
names, approved MCP App origins and any AS origins confirmed under §5.8. It is recorded as
`consented_hash = config_hash`. A server with `consented_hash ≠ config_hash` cannot start
(`mcp.consent_required`) and appears with a "Review" action. `mcp.testDraft` for stdio runs the
command once, so the test button itself shows the same consent summary first.
An unconfirmed stdio test returns the masked summary and hash only. Recompute it
before spawning and require the matching `confirmedHash`. A draft test authorises
one attempt, grants no stored consent and leaves no running server (R555).
The consent view lists the applicable warnings for a shell, missing values, an
unsandboxed process or installation scripts using message keys (R730).

### 5.3 Minimal environment

A stdio child gets exactly the L03 §5.5 environment for the MCP consumer (base allow-list plus the
server's own `env_json` entries, refs resolved by the vault at spawn time), with `TMPDIR`/`TEMP`/
`TMP` pointed at `<MCP root>/tmp/<server_id>/`. L03 §5.5 is the only list; this module adds
nothing else. No `SSH_AUTH_SOCK`, cloud credentials, `GITHUB_TOKEN` or `NODE_OPTIONS` unless the
user adds them as server env (L03's never-passed list still wins). `cwd` defaults to
`<MCP root>/data/<server_id>/`. A secret value enters argv only for an argument the user stored as
a secret (`args_json` `{ ref }`, resolved at spawn through `secrets.resolveForSpawn` and primed
into the redactor for that child); it never enters the database, a view, a log, the session log or
a run bundle. Env values never enter argv (for `oci` see §5.1). Stderr is passed through the L03
redactor, which knows the exact secret values of that server.

Installer helpers run with the private install directory as `HOME`. On Windows
use that same directory as `USERPROFILE`. Keep the normal platform allow-list
on every invocation, including lock replay (R2180).

**Platform binding (R1422).** Build a dedicated MCP spawner over the normal
process registry. Permit reviewed keys and the base and MCP consumer rows
only. Reject forbidden names without regard to case. The test profile uses its own
home and empty search path, refuses package helpers and permits no proxy
destinations. Bind import reads to files under that home and verify the opened
file identity. Read project sources only for registered local project paths supplied
by the repository owner (M6). Resolve managed pins for the running architecture
and OS, using the macOS product version for compatibility releases. Read the
workspace runtime preference on each decision.

### 5.4 Sandbox

When a reviewed Python environment uses a managed interpreter, resolve
the interpreter before spawning. Grant read access only to the selected
installation under `runtime/python/`. Do not grant the shared parent, another
version, the uv cache or a new write root (R2181).

`sandbox=1` wraps the launch with the same sandbox runtime L09 §5.10 uses for the shell (Seatbelt
on macOS, bubblewrap on Linux): writes allowed only to the server's data and temp dirs in the MCP
root; reads allowed to its package dir and the toolchain paths, denied for the L09 §5.9 denylist
(the data directory, `~/.ssh`, credential stores, CLI config dirs); network egress only to
`sandbox_hosts_json` (default empty; registries are not needed at run time because packages are
pre-installed). Roots (§5.9) are advisory to the server and are not a control; only the sandbox
limits what a server can read.

Bind a separate listener credential to each sandboxed peer on the common
sandbox proxy port (R1420). Match only its reviewed host names, ignoring
DNS case. Reject all other destinations without a run approval. The shared
dialer still rejects local and reserved addresses. Closing the peer retires
its credential and active tunnels.

Test host isolation against a real read-only bind and the underlying host filesystem.
Bubblewrap may accept a write to a hidden path in its private, temporary mount.
That path must leave no host file and a pinned script must remain read-only.
Seatbelt must also reject the out-of-scope creation itself (R748).

The switch follows L09 §5.10's process sandbox for the OS. Where L09 has no mechanism it is
disabled with `mcp.sandbox_unavailable` and a reason param — `no_os_sandbox` on Windows (L09
§5.10's Windows row), `userns_restricted` on Linux when bubblewrap cannot create an unprivileged
user namespace (the default on Ubuntu 24.04 with AppArmor restrictions; the probe runs once per boot
and the message links to L29's instructions, which the user can apply) — and the row offers the
container alternative: the same server as an `oci` launch (`--network none` unless hosts are
listed, read-only root, only its data dir mounted), when an image exists. The default is off
because most servers need network; the consent dialog states "not sandboxed".

### 5.5 Namespacing

A consent-preserving rename of a standalone server replaces the exposed names in the
stored review and signed inventory in the same write. Verify each old override against
the original server and definition hash and sign the replacement. Conflicting names,
a changed owner, missing signatures or unapplied restrictions abort the move. Changing
only the timeout updates the active index as well. Removing a server releases its aliases,
including when removal uses the locked-vault overlay (R2080).

Exposed tool name = `mcp__<server-slug>__<tool>`, built by L08's naming rule (L08 §5.1: lower-cased,
characters outside `[a-z0-9_]` replaced by `_`, names over 64 characters keep the first 57 and
append `_` + 6 hex of sha256; a collision rejects the later definition with `tool.name_conflict`,
shown on the server row). Integration servers use `<integration-key>__<tool>` (L16).
When a connector also has native tools, index those under
`<integration-key>__api__<tool>` to keep different schemas and permissions
distinct. Every MCP review preserves the signed native entries for that
integration, including when the last MCP tool is disabled (R775).
The
model sees the server's `title`/`description` wrapped in the untrusted-content delimiters of L07.
Tool results are untrusted content and taint the run (L09).

### 5.6 Hash pinning

`def_hash = sha256(canonical JSON of { name, title, description, inputSchema, outputSchema,
annotations, _meta.ui })` with keys sorted and whitespace removed. Checked on every `tools/list`
(at start, on `notifications/tools/list_changed`, and every 30 min while `ready`). New or changed
tools follow §4.3; one `mcp.tools_changed` event per comparison creates one inbox item ("needs
you": "<server> changed 2 tools") opening the review list, which shows a word diff of the
description and a JSON diff of the schemas. `auto_accept_tool_changes` defaults to 0 for
user-added servers and 1 for integration servers (L16 §5.5); changing it requires local-desktop. It
accepts only a changed definition whose derived risk classes (§5.7) do not grow; new tools and
class-raising changes always wait for review. Every auto-accepted change is still logged as an
event. For integration servers the review inbox items are batched: at most one per integration per
day, listing every pending change across its accounts.

Keep the last approved definition for the review diff while a replacement awaits
review. The review uses the hash of the complete displayed tool set. Recompute under
the writer before applying any approval or rejection. A stale snapshot fails the whole
request with `mcp.hash_stale`, even if every name still matches (R556).
Bind the revision to the server consent, enabled state, manual raises, prior decisions
and original names. Compare again inside the transaction after any vault round trip.
A list that a server tells again writes only the tools that changed, and nothing when none did
(R5498).
An ambiguous approval or an unknown tool rejects the entire batch. A manual raise
can add a class even if an annotation also declares it today. Keep the added class
through later observations. Withdraw an unavailable row and its search entry in
the same transaction as the review. Apply signed changes or the locked revocation
overlay to the L08 index. A preview exceeding 200 tools returns the first 200 by name
and the warning key `mcp.tool_limit` (R736).

### 5.7 Risk classes of MCP tools

Default classes: `network` for HTTP servers; `execute` for stdio servers. Added from annotations
(untrusted, so they can only raise, never lower): `destructiveHint=true` → `delete`;
`readOnlyHint` not true → `write`; `openWorldHint=true` → `send`. Integrations add classes per
catalogue scope and per-tool policy (L16 §2.1). The user can raise a tool's classes in the review
list (stored in `mcp_tools.risk_json`). L09 decides. The classes this module writes to L08
`tool_definitions.classes` (§5.9) are a cache for `tools.list` and search only: at decision time
L08 §5.3 step 3 recomputes an `mcp` row's declared classes from `mcp_tools` (the transport default
above plus the annotations and the user's raises), and `taints` is true for every MCP tool by
origin. "Default-derived" means exactly the transport default (`network` or `execute`).

L08 obtains both the declared classes and transport defaults from the current
approved definition on each read. Only a verified override may drop a transport
default. A retained search hit grants no permission (R1230).

### 5.8 Streamable HTTP and OAuth 2.1

The Core binds OAuth once per boot (R1460). Resolve user-managed servers from
the consented launcher record and reject integration-managed servers on this path.
For account drafts, require the initiating account when specified and select the
entry again from the trusted catalogue. Keep the browser opener and connection
transport internal. In test builds deny vendor traffic by default, including runtime
archives and registry requests. Only an in-process fixture can supply transport
and browser callbacks. Close authorization before its transport.

One Core listener belongs to one flow (R641). Bind before registering redirects.
Require a GET with the exact loopback Host, path and a single matching state.
The page contains only fixed bilingual text. Cancellation closes outstanding sockets.
A duplicate authorization code, issuer or error parameter cannot complete a grant.
Use the same absolute ten-minute deadline for discovery, user decisions and exchange.
Core composition supplies the authorization manager, guarded connection transport
and bundled catalogue as separate dependencies. Account adoption and refresh share
the same grant owner. Consumers obtain only the operations their flow needs (R587).
The MCP module also exposes the supervised launcher factory. Endpoint resolution,
private lock content and process handles stay inside Core. Keep test launchers,
simulated peers and sentinel environment values in the fixture tree (R588).

- Transport: Streamable HTTP only; servers that answer the initial POST with 404/405 and expect
  the 2024-11-05 HTTP+SSE transport fail with `mcp.transport_unsupported`. Protocol versions
  accepted: `2026-07-28`, `2025-11-25`, `2025-06-18`, `2025-03-26` (negotiated by the SDK); older →
  `mcp.protocol_version_unsupported`. The SDK asks with `server/discover` first. A server that
  answers this question with 404, 405 or a server error is an older one: the SDK goes on with
  `initialize`, and only the answer to that one counts (R5834). The question has 15 s over HTTP and
  3 s over stdio.
- URL rules: `https:` required except `http://127.0.0.1|localhost|[::1]` (e.g. the Figma desktop
  server, L16). Redirects are not followed for MCP requests.
- Static auth (`auth_kind='headers'`): header values from the vault, sent only to the configured
  origin (never on a request to another origin, including OAuth requests and a redirect target,
  which is not followed anyway).
- **Server-supplied URLs opened by the OS.** The authorization endpoint (below), a URL elicitation
  (§5.11) and an L16 device-flow verification URI are not fetched by the Core but handed to main's
  `os.openExternal { url, source: 'server' }`. Each must pass the external-URL allow-list owned by
  L03 §5.12, `isOpenableExternalUrl(url, 'server')` (`https:`; `http:` only on a loopback host; no
  userinfo), before Koda offers to open it; main applies the same function again and refuses
  anything else with `net.blocked_scheme`. An `authorization_endpoint` that fails it
  fails discovery with `mcp.oauth_metadata_invalid`; a failing elicitation URL is declined.
- **Every OAuth request goes through the SSRF guard (edge5#8).** Each request to a URL taken from
  server or AS metadata — `resource_metadata`, the PRM `authorization_servers`, AS and OpenID
  metadata, `registration_endpoint`, `token_endpoint`, `revocation_endpoint`,
  `registration_client_uri` — goes through `net.guardedFetch('mcp-oauth')` (L03 §5.11: https only,
  port 443, no redirects, no cookies, its size and time limits), so a server or AS that names a
  private, loopback, link-local or metadata address fails with `net.ssrf_blocked` before any
  request leaves. The only exemption is a URL whose origin equals the user-configured server origin
  (so a loopback server with its own AS, such as a desktop app's server, keeps working), or whose
  origin the user confirmed for this server (`oauth_allowed_origins_json`, below). The issuer
  confirmation below comes after discovery, so the guard, not the confirmation, is what protects
  discovery.
- **Private authorization server.** When a discovery or endpoint URL of a user-added server fails
  the guard's address rule (a private or loopback address), its port rule (not 443) or both, and no
  other rule, as L03 §5.11 "Confirmed authorization-server origins" words it, the guard sends nothing to that
  origin and the flow stops in `confirming-issuer` with `reason = 'private_origin'`. A URL failing
  any other rule is refused `net.ssrf_blocked` and never offered. The dialog shows the origin and the statement
  `mcp.oauth.private_issuer_risk` ("this sign-in server is on your private network or a non-standard
  port; continue only if it is your identity provider"). `mcp.confirmAuthIssuer` (local-only)
  records the origin in the server's `oauth_allowed_origins_json` (part of `config_hash`, never
  exposed to devices), and discovery resumes. A recorded origin is user configuration in L03 §5.11's
  sense and is exempt like the server origin, for that server only. Never offered and never exempt:
  a non-`https` scheme, link-local addresses (`169.254.0.0/16`, `fe80::/10`) and the cloud-metadata
  addresses of L03 §5.11; they fail with `net.ssrf_blocked`. Catalogue integrations (L16) never take this path; their issuers are fixed.
- Discovery and registration (R642) use a fresh guarded request for every physical hop.
  Reject malformed endpoints before prompting or opening the browser. Match the resource
  on a segment boundary, including any resource query. An explicit catalogue issuer is
  authoritative. Never infer a pre-registered client from an arbitrary discovered issuer.
  A catalogue row without an issuer may use DCR or BYO. Compare sites including private
  suffixes. Ignore unknown metadata extensions and validate each consumed field.
- OAuth discovery: on 401, read `resource_metadata` from `WWW-Authenticate`; then try
  `/.well-known/oauth-protected-resource<path>` and `/.well-known/oauth-protected-resource`
  (RFC 9728). The first place with a readable document counts: a wrong status, a page of HTML or
  JSON of another shape moves on to the next one. An optional field may be `null` (R5830). The PRM
  `resource` must equal the server URL or be a path prefix of it on the same
  origin (`mcp.oauth_resource_mismatch` otherwise). AS metadata: RFC 8414 well-known, then OpenID
  discovery. The metadata `issuer` must equal the issuer identifier the discovery URL was built
  from, apart from one slash at the end (RFC 8414 §3.3; otherwise `mcp.oauth_issuer_mismatch`). For
  a catalogue entry it must be the issuer of the entry, or one on the origin of the MCP server
  itself: each region of Datadog is an issuer of its own. `code_challenge_methods_supported` must
  include `S256` (`mcp.oauth_pkce_unsupported`). `authorization_endpoint` must pass
  `isOpenableExternalUrl(url, 'server')` (L03 §5.12: `https:`, or `http:` on a loopback host such as
  the exempt user-configured loopback origin); otherwise `mcp.oauth_metadata_invalid` and nothing is opened.
- **Issuer on another domain.** For a user-added server (not a catalogue entry), when the
  registrable domain (public-suffix list) of the AS issuer differs from the server's, the flow
  stops in `confirming-issuer` and the dialog shows both origins ("<server> wants you to sign in
  with <issuer>"); the browser opens only after `mcp.confirmAuthIssuer`.
- **Loopback redirect URIs.** Koda registers three fixed ports: `http://127.0.0.1:47613/oauth/callback`,
  `http://127.0.0.1:47614/oauth/callback`, `http://127.0.0.1:47615/oauth/callback` (constant
  `KODA_OAUTH_REDIRECTS` in `src/contracts`). The same list is in the CIMD document (L16 §5.3), in
  every DCR registration and in the BYO guides. A catalogued vendor that refuses an address in the
  redirect has `redirectHost: 'localhost'` (L16 §2.1): the redirect then reads `http://localhost:<port>/…`,
  the listener still binds only 127.0.0.1, and it answers only to that name. The flow binds the first free port of the three; if
  none is free and the AS has a `registration_endpoint`, it performs a per-flow DCR with one
  ephemeral-port URI. That registration serves one flow and the grant that comes out of it, and it is
  deleted with RFC 7592 together with that grant: without its client the grant could not be renewed
  (R5833). A flow without a grant deletes it at its end. Without a `registration_endpoint` the flow
  fails with `mcp.oauth_ports_unavailable`.
- Client registration, first match wins:
  1. **Pre-registered**: a client id that a build or an installation supplies (L16 §5.3.1), used only for
     the resources the catalogue entry binds to that issuer. A vendor that gives a desktop app a secret
     gets it at the token endpoint, from the vault.
  2. **CIMD** when the owner configuration is active (L16 §5.3) and AS metadata has `client_id_metadata_document_supported: true`: `client_id` =
     the constant `KODA_CIMD_URL` (value, content and hosting in L16 §5.3). Used for catalogue
     entries bound to that issuer, and for a user-added server only when the issuer's registrable
     domain equals the server's (otherwise DCR or BYO below, after the confirmation above).
  3. **DCR** (RFC 7591) when `registration_endpoint` exists: `client_name: "Koda"`,
     `token_endpoint_auth_method: "none"`, or, for an AS that does not list `none`, its
     `client_secret_basic` or `client_secret_post`; `grant_types`: `authorization_code`, and
     `refresh_token` unless the AS lists its grant types without it;
     `redirect_uris` = `KODA_OAUTH_REDIRECTS`; stored with `bound_origin` = the server origin and
     reused only for that origin (other accounts of the same server reuse it; other servers of the
     same issuer register their own). A secret that the AS issues, asked for or not, is a vault
     secret of its own that only the token and revocation endpoints receive. It is used the way that
     the AS answered, and until it expires (R5832). A sign-in that follows an expired grant registers
     again, because the vendor may have forgotten the client.
  4. **BYO**: the flow enters `needs-client`; the user pastes a client id (and secret for a
     confidential client, stored in the vault), registered by them with `KODA_OAUTH_REDIRECTS`. Resume the same flow through
     `mcp.provideAuthClient` only from the originating client in `needs-client`. Reject
     cancelled, expired and already resumed flows before claiming a form (R558).
     For the same issuer, resource origin and client ID, compare a newly submitted secret
     with the bound secret in the Core. Retire the duplicate form, reject a mismatch and
     never overwrite the shared registration (R2170).
- Authorization request: system browser via main's `os.openExternal { url, source: 'server' }` (L01 §3.6); PKCE S256 with a 64-byte
  verifier; `state` 32 random bytes; `resource` = the PRM's own name for the server (RFC 8707 and RFC 9728
  §7.3; the server URL when there is no PRM). The OAuth API of a native connector is no MCP server
  and gets no `resource`: Microsoft refuses a request that has one (R5831). `scope` = the `scope`
  from `WWW-Authenticate` if present, else the
  intersection of PRM `scopes_supported` and what L16 requests, else all of `scopes_supported`,
  which is the order of the MCP specification; `offline_access` is added when the vendor lists it.
  The loopback listener
  binds `127.0.0.1` only, serves only `/oauth/callback`, answers any request without the flow's
  exact `state` with 400 and stays open, and closes on the valid callback or after 10 min. A local
  page therefore cannot end a flow.
- Callback checks: `state` matches (`mcp.oauth_state_mismatch`); when AS metadata has
  `authorization_response_iss_parameter_supported`, `iss` is there, and an `iss` that is there
  equals the issuer (RFC 9207, `mcp.oauth_issuer_mismatch`). A catalogue entry without an issuer
  (Bitbucket) knows only the origin of its sign-in page, and compares that. The listener answers with a static page in en/pt-BR from the app
  bundle and no script.
- Token request: the authorization-code exchange and every refresh request carry the same
  `resource` as the authorization request (RFC 8707). A client secret goes into the `Authorization`
  header, or into the form when the AS lists `client_secret_post` and not `client_secret_basic`.
- Token response checks (R5830): `token_type` = Bearer in any case and with any space around it, and
  a response without one is Bearer. The access token is any visible ASCII. `expires_in` is a number
  or a number in quotes, and a missing one means that nobody knows the end. An answer with `error`
  is a refusal also with HTTP 200. The `aud` of a JWT from a user-added server must contain the
  resource or its PRM name, and its `iss` must be the issuer (`mcp.oauth_audience_mismatch`). A claim
  that the token does not have says nothing. The token of a catalogue entry is opaque to Koda, also
  when it looks like a JWT: RFC 9068 §6 tells a client not to read it, Microsoft's documentation does
  too, and the entry fixes the issuer, the endpoints and the server already (ADR 0207). Tokens
  go straight to the vault; only refs are stored.
- Granted scopes: the `scope` of the response, else what was asked for. A permission that comes back
  as the full address of the one asked for counts as that one (Microsoft), and a refresh token
  proves `offline_access`.
- A sign-in that fails names its step: `mcp.oauth_registration_failed`, `mcp.oauth_refused` (the
  sign-in page sent an error), `mcp.oauth_exchange_failed`, `mcp.oauth_denied`,
  `mcp.oauth_timed_out`. `params.reason` is one word of a closed list, such as `invalid_client` or
  `timeout`. No other text of the vendor reaches a person or a log (R5835).
- Use: a token is attached only to requests whose origin and path prefix match the grant's
  `resource`. **No token passthrough**: tokens are never given to agents, tools, CLI runtimes,
  other servers, MCP App frames, or logs; Koda never accepts a token from an MCP server to use
  elsewhere.
- A server URL with a vault reference can contain a private path or query. Use its
  origin with a trailing slash for the public OAuth resource indicator. Require
  the complete endpoint at dispatch and retain it only inside encrypted metadata.
  Store just the origin in the grant index. Never build a discovery path from
  private segments or copy them into an authorization URL (R644).
- Grant custody (R643). Bind the resource, owner, issuer, client and token references to
  guarded endpoints in encrypted vault metadata. Never reconstruct missing metadata from
  a mutable server row. A legacy grant without metadata needs sign-in. Preserve credentials
  under a distinct vault owner per generation, swap all refs together and clean up the old
  generation in the same transaction. Before adoption an account may probe only its own
  pending credential from the originating client. Expiry or cancellation discards it.
  Commit identity, grant and reciprocal account pointers in one transaction after the probe.
- Refresh: single-flight per grant, at `expires_at − 5 min` or after one 401;
  pass the rejected headers to the Core so a late response for an old token does not
  trigger a second rotation. Recheck grant identity at dispatch and commit. Rotation stores the
  new refresh token before the old is discarded (one SQLite transaction plus vault write). A
  timeout, a dead network, a 5xx or `temporarily_unavailable` decides nothing: the grant stays
  `valid`, the request fails with `net.unreachable`, and the next one tries again (R5833). Only an
  answer about the grant expires it. A
  `403 insufficient_scope` starts a step-up flow with the union of scopes (needs the user; the run
  is `waiting_input`, §4.5).
- Revocation on remove/disconnect: RFC 7009 `revocation_endpoint` for the refresh then access token
  when advertised; RFC 7592 `DELETE registration_client_uri` when the last grant of a DCR client
  goes away. Retire the local registration before waiting for remote deletion so a new
  sign-in cannot reuse a retiring client (R645). Failures are logged, never block removal. The port `McpPort.revokeAll()` revokes every
  standalone server grant this way (5 s per grant, failures returned as a list). L16 owns
  account grants during wipe. Report the vendor outcome to L16 on disconnect too.
  For an integration without an automatic method return failure for manual follow-up.
  Slack user grants use L16 §5.7 instead of RFC 7009 (R2200, R2201).
  A remote-only BYO client binds the exact catalogue MCP URI,
  including its path, under the same matching rules as discovery (R738).
  If removal races a refresh, deny local dispatch immediately. Attempt revocation of any late successor before discarding it, without revoking a replacement account’s grant (R2172). Report a successful removal only when the original revocation and any concurrent successor revocation have been confirmed by the time removal completes. A pending response must not delay local removal (R2213).

### 5.9 Exposure to sessions

When a live refresh withdraws a standalone tool, preserve its signed disable
and additional risk classes in the retained review. A returning definition
must respect these restrictions even when its approved hash matches (R2160).

Disabling the standalone server or editing it in a way that requires new consent
withdraws its index. Preserve disabled tools and extra risk classes in the saved
review. A future configuration cannot inherit exemptions from that index. Keep
account-managed entries under their own integration's lifecycle (R2080).

During HTTP version negotiation, preserve a local `net.timeout` or `net.unreachable`
wrapped by the SDK so account health can count the failed attempt (R2280).
Keep cancellation and startup deadlines distinct. Never infer reachability from a
peer message or a generic session failure.

The launcher owns the process and peer lifetime. The dialer negotiates one live peer over
the supplied endpoint. Acquire a lease for preview or enabled use and release it in a
finally block. Protocol code may not spawn a process. A stopped peer cannot retain a usable
tool preview. Authorization attaches credentials only to the bound resource after review.
The caller cannot supply transport policy over RPC. On stdio, the SDK reads and writes
the supervisor's existing pipes. It owns framing and version negotiation. The launcher
owns signals and orphan cleanup. Malformed frames and disconnects produce a typed
failure without forwarding remote diagnostics. Each HTTP request checks the configured
endpoint before reading credentials, disables redirects and uses one guarded request
per attempt. A failed OAuth refresh or a second HTTP 401 passes the exact
server ID and configuration digest back to the triggering operation for
user reauthorization. Preserve that binding on a 403 scope challenge.
Carry the actual header snapshot from the final physical request into the
grant check. A response for a superseded grant must neither expire its
replacement nor open a scope request for it (R773).
Never turn a static-header refusal or a transient transport error into
an OAuth grant (R769). Only an explicit OAuth 401 permits a single refresh and retry. An
insufficient-scope challenge signals the active call and never resends it (R734).

- Effective servers of a session = enabled workspace servers ∪ the agent's servers ∪ the project's
  servers (coding sessions in a worktree of that project) ∪ integration servers of accounts the
  agent may use (L16), minus tools the agent's grants turn off.
- **Deferred loading**: for every approved, enabled tool of an enabled server this module upserts
  one L08 `tool_definitions` row (`origin = 'mcp'`, `origin_ref` = server id, `definition_hash` =
  `def_hash`, classes from §5.7) and deletes it when the tool or server stops being usable; the FTS
  row follows by L08's triggers. Definitions come from `mcp_tools` (no process start needed), so
  searching and loading them never starts a server. MCP and integration tools are "deferrable" in
  the L08 §5.8 sense: the threshold (≤ 15 000 tokens and ≤ 10 % of the window, else deferred),
  `tool_search`, the 64-tool cap and LRU eviction are L08's; this module supplies each tool's
  `token_estimate` (computed once per `def_hash`). This module has no deferral threshold of its
  own and there is no MCP-specific search tool (R6).
- Processes start on the first call that needs them; the call waits for `ready` up to the
  `starting` timeout.
- **CLI runtimes** (L05) never get the user's MCP servers, raw server configs or secrets (R7). MCP
  tools reach a CLI session only through L05's loopback bridge server `koda`: the bridge lists the
  same namespaced, approved tools and routes calls back to this module, so consent, hashing,
  guardrails, per-call logging and secret isolation still apply. Servers a CLI loads from its own
  config under the system login are outside Koda's control (L05 §5.9 marks them N).
  Recompute the run's exposed definitions for each bridge request. Give the CLI only
  model-visible descriptions, schemas and model results. A disabled tool must disappear
  from discovery and lose any pending permission to dispatch (R3136).
- **Roots**: one process per server per target is shared by all sessions (§8), so a stdio server's
  `roots` = the union of the worktrees or output dirs of the sessions currently using it (`file://`
  URIs); Koda sends `notifications/roots/list_changed` when the set changes. HTTP servers get none.
  Only a live local call can hold a root. The Core obtains the absolute directory
  from its run scope. Concurrent calls using the same directory share one entry
  until the last lease finishes, including timeout and cancellation. A replacement
  peer always starts with an empty set (R744).
  Roots are advisory; the sandbox (§5.4) is the control. **Sampling** is not advertised.
  **Resource subscriptions** are not used.
- **Core-internal calls** (for L13 knowledge sync): `McpPort.callInternal({ serverId |
integrationAccountId, tool, args, purpose })` runs outside any run with principal `system`. It is
  allowed only for tools in state `approved`, enabled, whose derived classes (§5.7) are a subset of
  `{ read, network }` (otherwise `mcp.internal_call_refused`). Rate limit: 60 calls per minute per
  server or account (token bucket; excess waits, never drops).
  Use a burst of 60, then one new token each second. Direct and indirect access to
  one integration share the account bucket. Waits use the injected clock, stop on
  cancellation, and do not hold a server or a concurrency slot (R745). A call through an integration
  account writes an L16 activity row with `agent_id` null. Results are untrusted content and are returned to the caller as such; the
  caller (L13) owns their taint marking.

For internal sync, resolve a single enabled server and validate the account, origin,
reviewed tool, derived classes and JSON arguments before starting a process. Reject
ambiguous account mappings. Repeat the checks against the exact configuration
and peer after waiting. Do not expose an app-only tool through search, model or
internal sync. Never forward a peer error string or a credential through this port.
An account read records the raw tool name and result status without argument or
response bodies. Store no agent id for a system call (R750).

### 5.10 Registry discovery

`GET https://registry.modelcontextprotocol.io/v0.1/servers?search=<q>&cursor=&limit=30`, cached in
`mcp_registry_cache` for 24 h; full refresh uses `updated_since`. A `RegistryEntry` shows name,
description, version, repository URL, and per package `{ registryType, identifier, version,
transport }` or per remote `{ url, type }`. Installing prefills the draft with the exact version;
registry text is untrusted (plain text, links not clickable without confirmation). Offline: the
cache is shown with its age. Return a validated page immediately even at or beyond 24 h.
Refresh an expired page in the background once per query and cursor. Failed, malformed or
cancelled responses leave the previous page intact. Cancel and drain outstanding requests
at launcher shutdown. A miss still waits for a validated page (R1581).

### 5.11 Elicitation

Use the same form and decision blocks on the pinned card and in the transcript. An
unanswered request that ends carries `closedReason` with `expired` or `cancelled`
without a submitted value or selected option. After a restart, expire the abandoned
request and update only its own block in its original run and session. A late response
cannot settle another request. The renderer drops held choices, removes the card and
shows the localized closure in the transcript even when the device clock is behind
(R2100–R2101, ADR 0118).

For a URL ask, validate the destination at the MCP boundary and open it only after a
local decision. The host applies the server-provided URL policy again (R2040).
A paired chat principal cannot approve a desktop URL launch. Reject that
action before consuming the question. Leave an untouched optional group
of checkboxes out of an answer, preserving required-field checks (R2185).

R1382. Write the input event and its validated form or decision with the transition
to waiting for input, releasing the native slot and suspending the running timer.
Resume after the last matching response or timeout, respecting pause, stop and
slot availability. Only the server identifier goes on the domain bus. A steer,
shutdown or restart cannot transfer an old answer to another call.

R951. Bind the pending response to a live server, run and session. Keep the server message,
raw schema, URL and answers out of the audit row. Only the validated field descriptors or URL
origin enter the wait block. Reject unknown answer keys, invalid types, option values and
missing required fields before releasing the wait. Expiry, shutdown, disconnection and
revocation consume the wait once. An orphaned pending record expires at startup.
A date field with `dateTime: true` collects a local date and time, converted to an ISO
timestamp with an explicit offset at submission. A plain date remains a calendar day.

The owner UI resolves `mcp.elicitation.*` and MCP app fallback and link
confirmation keys in the active locale. Peer-supplied questions remain
untrusted text, never translation keys (R743).

- `form` mode → a `form` block in the session (`MessageBlock` type `form`), mapping JSON Schema
  primitives: `string` → `text` (`textarea` if `maxLength > 200`), `string` + `enum`/`oneOf` →
  `select` (`radio` when ≤ 4 options), `boolean` → `toggle`, `number`/`integer` → `number`,
  `string` + `format: date|date-time` → `date`, array of enum → `checkbox`.
- Sensitive input is refused in form mode: when any field name or title matches, as whole words,
  `/\b(password|passcode|passphrase|secret|token|api[_-]?key|otp|pin|credential|private[_-]?key)\b/i`
  (so "shipping", "passenger" or "tokenize" do not match), or a field declares `format: password`, Koda declines the elicitation with `mcp.elicitation_sensitive` and shows no
  form (the protocol reserves URL mode for sensitive input). The run gets a tool result naming the
  refusal.
- `url` mode → a `decision` block showing the full origin, "Open in browser" / "Decline"; Koda
  never opens it automatically, only on the user's "Open in browser". A URL that fails the
  `isOpenableExternalUrl(url, 'server')` (L03 §5.12: `https:`; `http:` only on a loopback host) is
  declined at once (the server receives `decline`, the run gets a tool result with `net.blocked_scheme`) and
  no block is shown.
- Limits: 1 pending elicitation per server per run; 10 min expiry; schema ≤ 20 fields.

### 5.12 Import

In a masked configuration, `secretArgs` and `secretUrl` identify private
fields. `missingArgs` and `missingUrl` identify the subset for which the
Core has no value. The editor offers replacement only for a stored value.
Never send a placeholder as a credential (R2182).

Keep at most one ten-minute scan per client. Use opaque single-use ids and never expose raw sensitive candidate fields. Keep cached pages indexed by search text and cursor to replay their actual age offline. (R595).

Sources read (never written): Claude Code `~/.claude.json` (`mcpServers`, `projects[*].mcpServers`),
project `.mcp.json`, Claude Desktop `claude_desktop_config.json`; Codex `~/.codex/config.toml`
(`[mcp_servers.*]`); Cursor `~/.cursor/mcp.json` and project `.cursor/mcp.json`. Each candidate is
parsed into a draft with flags: `unpinned`, `runs-shell`, `windows-shim`, `has-secrets`,
`duplicate` (same config hash exists). The review screen lists command, args, env keys, flags and
target scope (user-level → workspace, project file → that project if added). Applying creates
servers with `enabled=0`, `origin='import'`. Limits: 200 candidates per scan; files > 1 MiB
skipped.

**Secret rule (import and `mcp.createServer` / `mcp.updateServer`).** A value is a secret when it
is an env value, a static header value, URL userinfo, or an arg, URL path segment or query value
that the L03 redactor's patterns match (`redactor.containsSecret`, L03 §5.6; e.g. a
`postgres://user:pass@…` argument, `--api-key=…`, a key in a personal server URL). Any hit sets
`has-secrets`. On import the value goes to the vault only when the user ticks "import values" for
that server, and is dropped otherwise (the entry keeps its position with no value and the server
shows "set this value"); in the Add dialog it always goes to the vault. The stored config holds
only the ref: an `args_json` `{ ref }` entry, `url` = origin with `url_ref`, an `env_json` or
`headers_json` ref. The review screen and every view show such a value as `•••`. The detection
result is shown per field, and the user can mark any other arg as secret in the same step.
The review positions refer to the source argument list. When Windows resolves
an npm shim, prepend the reviewed public script and shift every private position
by the same amount before dropping or storing the original values (R2180).

### 5.13 MCP Apps

Verify these rules with a reviewed stdio tool in a desktop conversation (R2020).
Only the desktop test passes the explicit fixture argument that selects the widget
with gesture and save controls (R2021).
Keep only declared and reviewed connect origins. Reload with a fresh origin.
A keyboard gesture permits at most one approval request. Repeated keydown
events and the click produced by that same key do not mint fresh gesture
evidence. Independent pointer and accessibility activations still count
(R2186). Stopping the server
cancels a pending save and prevents remounting. With Apps off, keep the text
and localized notice without reading the resource.

R1380. Attach the validated UI block to the generating tool step in the same
transaction as its sanitized result, after the result event. Require the original
agent message in the live session. Ignore UI from failed or displaced calls.
Only the result text belongs in model history. Identify a disabled-app notice by
the producing step on its block event so identical authored words survive.

R1383. A frame gesture creates an independent tool step without a model message.
Validate the persisted step and block on every access. The session must be active
and its current lead must match the producing agent. Calls require a running or
completed native run. Recheck these facts and the live target, including its
account, after approval. Disconnect, revocation, kill or shutdown aborts the
action. An outstanding approval cannot be reused after a restart.

R952. Bind the live app to its producing step and blob digest. Keep the trusted server,
agent, session, run, configuration hash and approved origin intersection in Core memory.
The registration and tool RPC identify that exact pair. They cannot select a server or
agent. Re-check authority before and after asynchronous reads and invocations. Stop,
shutdown or loss of authorization makes a stale block fall back to text. Reconciliation
retains an app blob for a matching message block but never grants access by digest alone.

R2273. A mounted block observes `mcp.appAvailable` for the same step and blob.
The query checks the caller and the live binding without issuing a new origin,
reading the document or consuming a gesture. A missing or revoked binding
returns `available: false`. Recheck on server, account, agent, conversation and
permission changes. On loss of authority remove the frame and its link
dialog, retain the text result and display the unavailable notice without
requiring a reload. Every action still checks its own authority.

MCP Apps ship in M5 behind the setting `labs.mcpApps` (default off, local-only; R32). It is an
opt-in the user can turn on; the Labs row states that server-supplied code runs in an isolated
frame.

- **Flag off**: a tool with `_meta.ui.resourceUri` renders its text result plus the notice key
  `mcp.app_available_off` ("this server offers a UI · turn on MCP Apps in Labs"). No `ui://`
  resource is fetched.
- **Flag on**, desktop renderer: the tool or resource renders as an `mcp-app` block. The HTML is
  fetched through `resources/read` (≤ 2 MiB), stored as a blob, and served on the custom protocol
  `koda-frame://<random-16-bytes>/` (one random origin per render, so frames never share storage).
- Frame isolation is L03 §5.9–§5.10 (owner of `koda-frame:`, the iframe `sandbox` attribute and
  the CSP, including `connect-src 'none'` and `form-action 'none'`). MCP Apps add: `connect-src`
  only for domains the resource declares **and** the user allowed for that server (an exception L03
  must grant, §11); main cancels every navigation of the frame after its first load
  (`will-frame-navigate`, so `location = …` cannot carry data out) and denies `window.open`.
  WebRTC and DNS hints are not covered by CSP; they are closed for every frame (MCP Apps and HTML
  artifacts alike) by L03 §5.10's single bootstrap `FRAME_BOOTSTRAP`, exported beside `frameCsp`
  and `ARTIFACT_CSP` in `frame-csp.ts` and prepended by the `koda-frame:` handler, and by L03 §5.8's renderer-session network rows. This
  document adds no bootstrap of its own. Main's permission handler denies media access to
  `koda-frame:` origins.
- R953. The host sends a public per-render frameToken in a `koda/frame` notification
  after the first bootstrap challenge. App requests echo this public token. The challenge,
  RPC capability and one-use gesture stay private. The host validates the JSON envelope and
  method parameters without importing Zod into the renderer (L30 §5.12). The Core validates
  RPC inputs with Zod. The Apps handshake advertises version 2026-01-26.
- Bridge schema (L03 asked for it): the frame talks to the host only through `postMessage`
  JSON-RPC 2.0 per the MCP Apps extension version pinned in M5. Accepted messages, each validated
  by the host and ≤ 256 KiB: the extension's initialisation handshake, size-change notifications, a
  request to open a link (shown through L03's link confirmation, never opened directly), and
  `tools/call`. Any other method gets JSON-RPC error `-32601`. Messages from a frame whose
  `frameToken` does not match its block are dropped.
- Follow the [MCP Apps tool visibility rules](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx).
  Absent `_meta.ui.visibility` permits both audiences. Explicit lists permit only
  the named audiences (`model`, `app`). Empty or malformed values permit neither.
  The signed internal index retains approved, enabled definitions for either
  audience. On a shared name prefer a model-visible definition over
  app-only metadata, preserving normal account order within each group.
  Ordinary inventory and internal sync require model visibility.
  An app inventory request requires the exact producing server in `appServerId`
  and app visibility, with the same scope and account checks (R1691).
- Tool calls from a frame go through `mcp.appToolCall`: only tools of the **same server**
  (`mcp.app_tool_foreign` otherwise); only within 5 s of a user click or key press inside that frame
  (the renderer issues a one-use `gestureToken`; `mcp.app_gesture_required` otherwise); evaluated by
  L09 as an agent-initiated call of the run that produced the block, **tainted**, with the server's
  tool classes — never as the viewer.
- Frames get no tokens, no secrets, no session data beyond the tool result that created them.
- **Paired devices** (flag on, device with scope `chat`, L24 §5.12). A phone browser has no
  `koda-frame:` protocol, so the device renders the block inside the static `frame.html` of its shell
  (L24 §5.12, R4920), which gets the stored HTML prefixed by a `<meta http-equiv="Content-Security-Policy">` equal to L03's frame CSP (a meta
  policy cannot be loosened by later markup) and L03 §5.10's frame bootstrap, and
  `sandbox="allow-scripts"` without `allow-same-origin`, `allow-top-navigation`, `allow-popups` or
  `allow-forms`, so the frame has an opaque origin, no storage shared with the PWA and cannot
  navigate the app. The HTML is data fetched with `blobs.read` (L14) over the encrypted channel; the
  relay serves no Core-supplied script (R51). The PWA bridges the same `postMessage` schema; a
  `tools/call` goes through `mcp.appToolCall`, which for a `device:` principal is `remote-allowed`
  with scope `chat` and keeps every rule above (same server, user gesture within 5 s, tainted
  agent-initiated evaluation by L09, so `ask` decisions become approvals answerable per L09). On the
  phone an app has no network, also when the user allowed domains for its server; the card says that
  this works on the computer only (R4921). `frame-src 'none'` of `frame.html` refuses a navigation of
  the document itself, so what it holds stays there.

### 5.13.1 Resource and prompt content

Commands revalidate the live enabled peer and caller after the read. List
resources in pages. Do not expose opaque vendor cursor values to another
server. Requests use the SDK and bypass stale content caches. Never interpret
an MCP resource URI as a local file or fetch it with an unrelated client.
Read only the exact requested URI. Return text inline up to 256 KiB. Stage
binary and longer responses through L14, and always return a pending upload
for the composer when `sessionId` is supplied. The uploader must be the caller.
The Core never sends a message by reading a resource. Prompt material also
needs review before the owner sends it. Reject content that contains a known
credential, including a credential in decoded binary data (R752).

In Chat, choose **From MCP** in the attachment menu, then a running workspace or
lead-agent server (R2301). Browse prompt arguments and paged resources. Insert text
and embedded text into the latest draft, preserving the message order. Label each
role unless the only message is from the user. Refuse the whole insertion when any
part has no usable text or the resulting send would exceed the L06 limit. The
composer cannot represent image, audio, binary or link parts as editable prompt text.
A resource joins the normal pending attachments. Dismissing the picker discards a
late answer. Changing sessions also releases unsent resource receipts. Only the
owner's send action submits the draft.

For prompts, check image and audio data and embedded resource blobs after
base64 decoding. Reject the whole response on malformed or sensitive data.
Check the aggregate wire limit before decoding (R2163).

### 5.14 Limits

Stop the initialization timer when the handshake settles. The first `tools/list`
has its own 15 s budget, including all pages, even after a slow handshake (R2292).

| Item                                    | Default                                                                                                                  | Range                                    |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------- |
| Servers per workspace                   | 100                                                                                                                      | fixed                                    |
| Tools per server exposed                | 200                                                                                                                      | fixed; more → first 200 by name, warning |
| Tool result size inline                 | 256 KiB                                                                                                                  | larger → blob pointer (L08)              |
| `tools/list` / `resources/read` timeout | 15 s / 30 s                                                                                                              | fixed                                    |
| Tool call timeout                       | 120 s, without the time that the person needs for a question                                                             | 5 s – 30 min per server                  |
| Concurrent calls per server             | 8                                                                                                                        | 1 – 32                                   |
| Ping interval while `ready`             | starts at 30 s (stdio) / 60 s (http), doubles after each healthy ping up to 5 min; any failure resets it (L27 idle rule) | fixed                                    |
| Core-internal calls (§5.9)              | 60 per minute per server or account                                                                                      | fixed                                    |
| Log ring per server                     | 3 × 1 MiB                                                                                                                | fixed                                    |

### 5.15 Remote hosts and remote-core runs (R29, R50)

L24b owns the transport, the run bundle and the credential channel; this section owns which servers
may run on a host and how they are pinned there.

- **Launch kinds on a host (edge3#12, R70 (2)).** A stdio server with `host_id` set may use every
  launch kind. Review install, consent, lock verification and reinstall are the rules of §5.1 and
  §5.2, executed on the host through its `Workspace` (L24b §5.34): the package directory is
  `~/.koda/n/<ns>/mcp/pkgs/<kind>/<name>@<version>/`, the interpreter is the host's own `node`/`uv`
  when new enough, else the managed runtime installed on that host after its own consent (L24b
  §5.34, the same pins as §5.17), and the lock produced there is the one hashed into
  `config_hash`. The consent summary names the host.
  - `binary`: the absolute path is a path on the host; at review the Core computes
    `package_integrity` and `file_hashes_json` on the host through its `Workspace` (SFTP-read
    bytes hashed on the desktop), and recomputes them before every start; a difference →
    `needs-consent`, as locally.
  - `oci`: the host's `docker` or `podman` (the L24b probe reports it), always by digest;
    `--network none` unless hosts are listed, as locally. A Docker of a Windows host that runs
    Windows containers is refused with `mcp.runtime_missing` (R5543).
  - `npm`, `pypi`: as locally, with `--ignore-scripts` / wheels only unless `run_install_scripts`
    was consented first.
  - An installation has a folder of its own below that one, `<mcp_id>-<ulid>/`, as locally. The
    installer gets an environment with `HOME` in that folder and the proxy variables of the host,
    nothing else of its user. The desktop keeps the lock. A Core uses its installation again while a
    checksum that the host makes of the files stays the same, and else installs again from the lock.
    The first installation after a start of the Core removes older folders of the same server
    (R4847).
  - What the host does for this has a name and typed answers: find a program, ask an interpreter for
    its version, make a private folder, run a step of an installer, give the checksum of an
    installation, take it away. A POSIX host does each in a fixed text of `sh`, a Windows host with
    its driver and PowerShell 5.1 (L24b §5.30, R5540).
  - On a **Windows host** a program without an ending is looked for as `.exe`, then as `.cmd` and
    `.bat`, in the search path of the connection and in the one of the user. A shim of npm is
    replaced by the script that it stands for and the `node.exe` of the host, as in §5.1 item 3, so
    both are in the review. Another batch file runs through `cmd.exe` with the safe line of L24b
    §5.30; an argument with a line break is `mcp.invalid_config`. `node`, `uv` and `docker` are only
    taken as an `.exe`. npm is the one beside `node.exe`, and a Python server is
    `.venv\Scripts\<bin>.exe` (R5541). An installer gets its own folder as `HOME`, `USERPROFILE`,
    `APPDATA`, `LOCALAPPDATA` and `TEMP`, a `PATH` with its runtime and the system folder, and of the
    host the variables that Windows itself needs and its proxy (R5542).
  - The sandbox switch on a host follows the host's mechanism (L24b §5.7 for agentless hosts, the
    host Core's L09 row for remote-core).
- **A server that moves (R5631).** `hostId` of `mcp.updateServer` puts an existing server on another
  computer, and `null` brings it back to this one. For the new place it is another server: the place
  is part of `config_hash`, so consent, the preview of the tools and the turning on are asked again,
  and the process on the old place ends before the change is stored. Kept: the name, the scope, the
  package with its version, the command and the arguments, the names of the variables, the references
  to their values in the vault and the limits. The review looks each of them up on the new place, and
  a command or a sandbox that is not there is refused. Not kept: the working directory, unless the
  patch names one, and what was found on the old place: the lock, the checksums and the installation,
  whose folder is removed. The runtime is the one of the new place.
- **HTTP servers** are reached from wherever the run executes: desktop runs connect from the
  desktop; host runs either call them through `home.mcp.call` (L24b §5.20) or, for an integration
  whose token may travel (L16 §5.11), connect from the host with that token.
- **Agentless host** (L24b §5.7): the server is spawned through that host's `Workspace` in
  streaming mode under the L24b §5.6 stream supervisor (`koda-hook supervise` or, without a helper,
  the `/bin/sh` supervisor; on Windows L24b §5.30's tier; channel pipes, no files; the process group
  is killed on channel EOF, SIGHUP or 15 s without a heartbeat, R73); env and secret-arg values
  are resolved on the desktop per spawn and sent only in the spawn's stdin script, never stored on
  the host. A secret argument is part of the server's own argument list there, as it is locally;
  users of the host can read that list, so a value belongs in `env`.
  A server that ended with its link did not fail: it is `stopped`, counts no failure, and the next
  call connects the host and starts it again (R4848).
  Every run whose loop is on this desktop may use the server, also one that works elsewhere. The
  folder of a run is an MCP root only for a server of the same machine (R4849).
- **Remote-core run** (M10 phase 2): servers "marked to run on that host" (stdio servers whose
  `host_id` equals the run's host and that the agent may use) run in the host Core. The run bundle
  (L24b §5.15) carries each such server's consented launch config, its lock, its env **names** and
  its secret args as refs by position (like env names); the value of every `secret://` env or arg
  entry is a credential ref delivered only by
  `hostlink.runs.credentials` and held in the host Core's memory for the run (L24b §5.10, R50 e),
  or, for an automation installed on an autonomous host, by the host vault (L24b §5.33.3). No env
  secret value (env or arg) is ever in the bundle, which the host persists. Tool definitions are taken from the
  desktop's `mcp_tools` (approved state only); a definition hash that differs on the host makes the
  tool unavailable for that run (`mcp.tool_changed`) until reviewed on the desktop. Every other
  server the agent may use (desktop-local stdio, HTTP, integration servers) is in the bundle with
  `via: 'home'` and runs on the desktop through `home.mcp.call` while the link is up (L24b §5.20);
  its credentials never leave the desktop. The desktop's L09 decides each such call itself with
  the caller treated as tainted (source `{ kind: 'host', ref: <hst_id> }` (L09 §5.15)); the host's verdict is recorded for audit
  only, and a call that asks waits for a desktop approval (R79).

### 5.16 Process interpreter summary

Koda never runs server code with Electron's binary: stdio servers run on the user's interpreter
(`node`, `uv`-created venv, `docker`/`podman`), on the managed runtime of §5.17, or as their own
binary (§5.1). Nothing depends on Electron's `RunAsNode` fuse.

### 5.17 Managed runtime (R66)

Stage authenticated archive bytes in a private directory. Validate the complete listing before writing payloads, skip internal npm shims and invoke npm-cli directly. Hold an installation lease for every consumer until exit. Retry interrupted transfers but retain failed digests across restarts. (R591).

Track managed launches from lease selection through cleanup. Runtime removal
drains initializing consumers too, without stopping a system runtime. Only verified
integrity failures persist against a digest. A local activation, policy or storage
failure permits another attempt with the same pin (R2151).

Resolve the target OS, architecture, Linux libc and macOS product version at the execution
site. Node 26 and 24 currently require macOS 13.5. For macOS 13.0–13.4 the signed build
publishes a Node 22 compatibility pin. Do not assume the Darwin kernel version is a product
version. Reconfirm before moving between majors. See [runtime metadata](../../research/integrations/runtime-pins.md).

When an npm or PyPI server needs an interpreter the system lacks, Koda offers to download one into
its own directory. Nothing is downloaded without consent and nothing is installed system-wide.

| Item         | Rule                                                                                                                                                                                                                                                                         |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What         | Node.js (current LTS line, with its bundled npm) and `uv`; Python for `uv` venvs is fetched by the managed `uv` itself (its own pinned, hash-checked python-build-standalone builds) into the runtime directory                                                              |
| Pins         | exact versions and, per `<os>-<arch>`, URL, size and SHA-256, from the build manifest's `managedRuntimes` (L29 §5.10); the pin lives inside the signed or SHA-pinned app, so it holds on the unsigned track (R31)                                                            |
| Source       | the vendor's release URL (nodejs.org, the `uv` GitHub release); the same archives are attached to Koda's GitHub Release as a mirror tried second                                                                                                                             |
| Preference   | a system runtime is used when present and new enough (`node` ≥ 20 with npm ≥ 9; `uv` ≥ 0.4) unless setting `mcp.runtime.preferManaged` is on                                                                                                                                 |
| Consent      | `mcp.installRuntime({ kind })` (local-only) after a dialog naming what, from where, the size, the directory, and that Koda updates it with app releases; recorded in `mcp_runtimes`. Consent covers updates within the same major version; a new major asks again            |
| Location     | `<MCP root>/runtime/<kind>-<version>/` (0700), Python under `<MCP root>/runtime/python/` (`UV_PYTHON_INSTALL_DIR`), `uv` cache under `<MCP root>/cache/uv/` (`UV_CACHE_DIR`); outside the data directory, so a sandboxed server can execute it (§5.4)                        |
| Verification | download to `<dir>.tmp-<ulid>`, size and SHA-256 checked before unpacking, unpack, `node --version` / `uv --version` must print the pinned version, then atomic rename; a mismatch deletes the download and is never retried with the same pin (`mcp.runtime_verify_failed`) |
| Updates      | a Koda release that pins a new version installs it on next need (within the consented major); servers restart on it at their next start; the previous version is deleted once no running server uses it                                                                      |
| Removal      | `mcp.removeRuntime({ kind })` stops servers using it and deletes the directory (they then need a system runtime or a new consent); "Delete all data" removes the MCP root (L02)                                                                                              |
| Environment  | servers on the managed runtime get its `bin` first on `PATH` in the L03 §5.5 MCP-consumer environment; no other process sees it                                                                                                                                              |

Persist a failed integrity check by `(kind, sha256)` with its time in
`mcp_runtime_failures` (R574). An interrupted transfer alone is retryable.
A failed update leaves the previous installation intact. Reject the same
integrity pin even after restarting the Core. Forget local installations
and their failure records on archive import.

`mcp_runtimes(kind TEXT PK 'node'|'uv', version TEXT, path TEXT, sha256 TEXT, consented_major
INTEGER, consented_at INTEGER, installed_at INTEGER, last_used_at INTEGER)`.

Runtime events: `mcp.runtime_installed` (`{ kind, version }`, bus) and `mcp.runtime_failed`
(`{ kind, code }`, persisted, inbox). Remote hosts use the same pins through L24b §5.34. The setting
`mcp.runtime.preferManaged` is about this computer (R5094).

## 6. Failure and recovery

| Failure                                              | What the user sees                                                                                                                                           | Retry                                                                         |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| Package install fails (network, integrity mismatch)  | row `error` "Install failed" + View log                                                                                                                      | manual; integrity or lock mismatch never retried                              |
| Runtime missing (no `node` ≥ 20 / `uv` ≥ 0.4)        | row `attention: runtime-missing` with "Install Node.js for Koda" (managed runtime, §5.17) or the system install link                                         | after consent and install, or a system install, then Start                    |
| Managed runtime download or checksum fails           | runtime job error; inbox `mcp.runtime_failed`                                                                                                                | download retried from the mirror; a checksum mismatch never with the same pin |
| Sandbox unavailable                                  | switch disabled with the reason (`no_os_sandbox`, `userns_restricted`) and the `oci` alternative                                                             | the user applies L29's fix, uses `oci`, or runs it unsandboxed after consent  |
| Spawn fails / exits before initialize                | `error` + log tail                                                                                                                                           | backoff §4.2                                                                  |
| Crash loop                                           | `failed`, inbox item                                                                                                                                         | manual                                                                        |
| Tool returns `isError`                               | preserve the untrusted result for the model and record non-retryable `mcp.tool_error` (R754). Do not reissue a remote write.                                 |
| Tool call timeout                                    | tool result `mcp.tool_timeout` in the run; MCP `notifications/cancelled` sent                                                                                | model decides; never auto-retried for non-`read` tools                        |
| 401 during use                                       | grant refresh; if refresh fails → `needs-auth`, the run is `waiting_input` with a sign-in request and inbox item (R5)                                        | after reconnect                                                               |
| Vault locked (passphrase mode)                       | the server cannot start; runs needing it are held `credentials` (L00 §5.1)                                                                                   | on `vault.unlocked`                                                           |
| Tool changed mid-run                                 | the changed tool disappears from the next step; a running call completes                                                                                     | after review                                                                  |
| Host offline (remote stdio)                          | server `stopped` with reason `host-offline`; runs needing it hold (`offline`)                                                                                | on `host.connected`                                                           |
| Core crash                                           | children reaped at boot (L01); servers return to `stopped` and restart on demand                                                                             | automatic on first use                                                        |
| Registry down                                        | cached list with age                                                                                                                                         | next search                                                                   |
| Elicitation unanswered                               | after 10 min the server receives `cancel`                                                                                                                    | none                                                                          |
| Sensitive elicitation                                | the server receives `decline`; the run sees `mcp.elicitation_sensitive`                                                                                      | none                                                                          |
| OAuth ports busy                                     | `mcp.oauth_ports_unavailable` naming the three ports                                                                                                         | user frees a port and retries                                                 |
| Core stops during a token refresh                    | nothing; at boot a grant found `refreshing` returns to `valid` and refreshes on next use (§4.4)                                                              | automatic                                                                     |
| Elicitation with no live run                         | nothing; the server receives `cancel`, the call returns `mcp.elicitation_expired` (§4.5)                                                                     | none                                                                          |
| A step of the sign-in fails                          | the step and, when the vendor gave one that Koda knows, the reason (`mcp.oauth_registration_failed`, `mcp.oauth_refused`, `mcp.oauth_exchange_failed`; §5.8) | user signs in again                                                           |
| The network drops or the vendor is down in a refresh | the call fails with `net.unreachable`; the grant stays (§5.8)                                                                                                | automatic on the next use                                                     |
| AS metadata names a non-https authorization endpoint | sign-in fails with `mcp.oauth_metadata_invalid`; no browser opens                                                                                            | none (server's configuration)                                                 |
| AS on a private address or non-443 port              | sign-in dialog asks to confirm that origin (`mcp.oauth.private_issuer_risk`); declined → `cancelled`                                                         | after the user confirms                                                       |

An MCP tool call is an L08 tool call: its lifecycle, the outcome-unknown classes and the
resolution options are defined once in L08 §4.1 and L06 §6.2. This module only reports whether the
request reached the server (sent bytes) so L08 can classify an aborted call.

## 7. Security

| Threat                                                                     | Control                                                                                                                                                                                                                                                                     |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Launch-time code substitution (`npx` latest)                               | exact versions with integrity; lock of the whole dependency tree in the consent hash; binary and argv-file hashes; re-consent on change (§5.1, §5.2)                                                                                                                        |
| Install-time code execution                                                | no lifecycle scripts, wheels only, unless `run_install_scripts` is consented first (§5.1)                                                                                                                                                                                   |
| Imported configs running arbitrary commands                                | import disabled by default, review screen, "runs a shell" consent statement as a usability aid, batch files run without cmd parsing of arguments (§5.1, §5.12)                                                                                                              |
| Tampered managed runtime                                                   | pinned size and SHA-256 from the app's build manifest, version check after unpack, directory 0700, consent per kind (§5.17)                                                                                                                                                 |
| MCP App frame on a paired device                                           | opaque-origin frame of the static `frame.html`, no network, no same-origin, no navigation; same tool rules as the desktop (§5.13)                                                                                                                                           |
| Rug-pull: tool text changes after consent                                  | definition hashing and re-consent; auto-accept never widens risk classes (§5.6)                                                                                                                                                                                             |
| Prompt injection via tool descriptions/results/resources                   | untrusted delimiters, taint, sensitive actions confirm (L07, L09)                                                                                                                                                                                                           |
| Secret theft by a server or the model                                      | minimal env (§5.3), secrets only as refs, redaction, no token passthrough (§5.8)                                                                                                                                                                                            |
| Phishing through form elicitation                                          | sensitive-looking fields refused in form mode (§5.11)                                                                                                                                                                                                                       |
| OAuth metadata pointing at internal addresses (SSRF)                       | every OAuth request through `net.guardedFetch('mcp-oauth')`: https, port 443, no redirects, no cookies, public addresses only; exempt only the configured server origin and AS origins the user confirmed before any request, never link-local or metadata addresses (§5.8) |
| Server-supplied URL opened by the OS (`file:`, `smb:`, a protocol handler) | `authorization_endpoint`, URL elicitations and device-flow URIs must pass the L03 §5.12 external-URL allow-list (`https:`; `http:` on loopback) before Koda offers them; main re-checks (§5.8, §5.11)                                                                       |
| Credentials in args or URLs of user-added or imported servers              | secret rule of §5.12: detected values go to the vault, stored and served only as refs (`•••`), never in a view, log or run bundle (§5.3, §5.15)                                                                                                                             |
| Token sent to the wrong server / mix-up                                    | resource-bound use, PRM resource check, metadata `issuer` equality, `iss` check, JWT `aud` check                                                                                                                                                                            |
| A user-added server borrowing Koda's identity at a legitimate issuer       | catalogue/CIMD clients only for bound or same-site resources; DCR per server origin; cross-domain issuer confirmation (§5.8). Residual: opaque tokens carry no audience Koda can check                                                                                      |
| Malicious authorization redirect / local page killing a flow               | fixed loopback ports, listener ignores requests without the flow `state`, PKCE (§5.8)                                                                                                                                                                                       |
| MCP App exfiltration or privilege use                                      | flag off by default; opaque random origin, CSP with `form-action 'none'`, navigation blocked, WebRTC removed, same-server tools only, tainted agent-initiated evaluation with a user gesture (§5.13)                                                                        |
| Server reading user files                                                  | optional sandbox with the L09 §5.9 denylist (roots are advisory only)                                                                                                                                                                                                       |
| Remote device adding a server                                              | create/update/consent/import are `local-only` (`rpc.forbidden`, reason `local_only`)                                                                                                                                                                                        |
| CLI runtimes bypassing guardrails                                          | `koda` bridge only (R7, §5.9)                                                                                                                                                                                                                                               |
| Remote-core host receiving unrelated secrets                               | only servers marked for that host travel in the run bundle; desktop-side servers run on the desktop through `home.mcp.call` (§5.15)                                                                                                                                         |

## 8. Performance

- Boot does not start any server. Idle Core CPU stays ≈ 0 % (L27). For the desktop
  check, reopen a profile with an enabled server, unlock and verify the saved approval
  without a new launch. Observe the same Core process in a visible window for 60 seconds
  before explicitly starting the server as a positive control (R2255).
- Tool definitions are served from SQLite; listing tools for a session ≤ 5 ms for 500 tools.
  Measure the first and repeated scoped inventory reads and exact-name lookups separately.
  Each read uses one SQLite snapshot for server consent, scope, account order and tools.
  Discard orphan account references and exclude disconnected accounts from scoped queries.
  Owner reindexing retains reviewed definitions across transient account failures.
  Reuse only verified user definitions with unchanged stored inputs and namespace.
  Re-evaluate integration policy on every read and isolate mutable results (R1690).
  Measure the full signed `tools.forSession` request separately, including the first
  call, median and p95. Its loaded names and deferred totals must agree on one revision
  (R2261). Session totals may omit description envelopes and use immutable definitions.
  After enabling a standalone server, reuse reviewed definitions only after comparing
  the namespace and all stored fields again. Recheck every permission (R2262).
- One process per server per target is shared by all sessions; calls are multiplexed by JSON-RPC id.
- `tools/list` hashing is done once per list response; logs are appended with a 100 ms buffer.
- Registry search answers from cache in ≤ 50 ms; network refresh in the background.

## 9. UI mapping

A desktop draft test clears the Secure Form value and asks for one-time consent before
launching. Saving a configuration requires a separate review and tool preview. Replacing
the value for an existing environment key preserves consent. Adding a new argument
requires a new review (R2120).

The agent editor uses the same review as Integrations before enabling a
server. Disabling an ordinary server is immediate. Managed accounts offer
their tool review here and keep connection ownership in Integrations.
Display command errors at the control and invalidate the MCP collection
on success (R766).

Onboarding offers the same explicit, opt-in import review as the MCP
editor. Settings shows the runtime inventory in Integrations beside the
MCP Apps preference. Mounting either surface cannot authorize a scan,
installation or removal. Device sessions do not offer local operations (R758).

| UI                                                                  | Source                                                                                                                                                                                      |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `services.integrations.mcpServers()` / `useIntegrations.mcpServers` | `mcp.listServers` (all scopes, paged; the page loads all ≤ 100)                                                                                                                             |
| `McpServer.status`                                                  | `running` = `ready`; `stopped` = `stopped`/disabled; `error` = `backoff`/`failed`/`needs-auth`/install error                                                                                |
| `McpServer.toolCount`, `tools`                                      | approved + enabled tools; names are server names (not exposed names)                                                                                                                        |
| `McpServer.error`                                                   | becomes a message `{ key, params }` (L00 §4.5)                                                                                                                                              |
| `McpServer.endpoint`                                                | `npm:<name>@<version> · <bin> <args>`, `uvx <name>==<version> · <bin> <args>`, `docker <repo>@sha256:<12>`, path, or URL; a secret arg as `•••`, a secret URL as its origin + `•••` (§5.12) |
| `McpServer.env`                                                     | `{ key, set: boolean }[]`; values never leave the Core                                                                                                                                      |
| `toggleMcp` / `restartMcp` / `removeMcp` / `addMcp`                 | `mcp.setEnabled`, `mcp.restart`, `mcp.removeServer`, `mcp.createServer`                                                                                                                     |
| `simulateMcpTest`                                                   | `mcp.testDraft`                                                                                                                                                                             |
| `buildMcpLog` / `McpLogDialog`                                      | `mcp.logs` stream                                                                                                                                                                           |

UI changes required:

1. `McpServer`: `env` becomes `{ key: string; set: boolean }[]`; `error` becomes a message object;
   add `attention?: 'consent' | 'auth' | 'tools-changed' | 'runtime-missing'`, `scope: { kind, id? }`,
   `origin`, `sandboxed: boolean`; add status `'starting'`.
2. `EnvVarRows`: existing values render as "set" with a Replace action; never prefilled.
3. Server row `⋯` menu gains "Review" (consent or tool changes) and "Sign in" (needs-auth); the
   row action shows "Review" instead of Start while consent is missing. Turning a server on opens
   an enable dialog that lists the previewed tools (`mcp.previewTools`) before enabling.
4. Sign-in dialog: a "confirm the sign-in site" step showing the server and issuer origins
   (`confirming-issuer`, `cross_domain`), or the private or non-standard-port origin with the
   `mcp.oauth.private_issuer_risk` statement (`private_origin`).
5. "Add MCP server" dialog gains: launch kind (npm / PyPI / Docker / Binary) with version field,
   scope selector (Workspace / Agent / Project), sandbox switch (disabled with its reason where
   unavailable), "Browse registry" tab, and the consent summary before Test on stdio.
6. New "Import MCP servers" review screen (entry point in the Add dialog and onboarding).
7. Tool review list (approve / reject, description and schema diff).
8. New chat block `mcp-app` (sandboxed frame on the desktop and, inside `frame.html`, on paired
   devices, behind `labs.mcpApps`), the `mcp.app_available_off` notice, and use of `decision` for
   URL elicitation.
9. "Install Node.js for Koda" / "Install uv for Koda" consent dialog (what, source, size, directory,
   updates with releases) and its progress (`mcp.runtimeJob`); Settings › MCP › Runtimes lists
   `mcp.listRuntimes` with Remove; the "runs a shell" statement in the consent summary.
10. Secret args and URLs render as `•••` with a Replace action; the Add dialog and the import review
    let the user mark an arg as secret.

**MCP draft review (R1100).** Bind each masked input to its own secure form. Clear the field on submission, retaining only its form id through preflight, confirmation and save. Changing the draft discards the test result and confirmation hash. A project is chosen by its name (R5633).

**Where a server runs (R5632).** While there is a host, the form asks "Runs on": this computer or a
host of the list. The check before saving runs there. The review, the row and the open server name the
host, never its id. A host that is not connected says so and can be connected from the form, with its
questions; what stops it is said in its own words. When Node or uv is missing on the host, the form
and the row offer them for that host (`hosts.installRuntime`), not the ones of this computer. A missing
Docker has only words. The sandbox switch says why it is off for the chosen computer (§5.4), and can
always be turned off. An import reads files of this computer, so its servers run here; the editor
moves them.

**Limits and rare permissions (R5633).** What a sandbox or a container may reach stands under the
sandbox switch: without it such a server has no network. "Advanced" has the time for a call, the time
without use until the server stops, the calls at the same time (§5.14), the scripts of an installation
(packages only), accepting changed definitions (§5.6) and the origins of MCP Apps (§5.13).

**MCP server actions (R1101).** Open a read-only review from the inbox link. Require separate gestures for config consent, tool preview and enabling. Show previous and current definitions, send decisions with the displayed hash and reload on stale responses. Render the last 500 streamed log rows by sequence.

**Review in the agent editor (R2183).** A disabled standalone OAuth
server awaiting authentication offers sign-in after consent. Refresh
its authorization state before preview. Server counts and names include
only enabled tools whose approved digest matches the current definition.
The review dialog still lists tools awaiting a decision or turned off.

**MCP sign-in (R1102).** Subscribe to the active flow until a terminal state or dismissal. Require confirmation of the two displayed origins, including the private issuer warning, before continuing. Bind optional client secrets to the exact flow. Closing a pending dialog requests cancellation even if start has yet to return.

**MCP discovery and import (R1103).** Search the registry on explicit submission, page by cursor and show the reported cache age. Selecting an entry fills an editable draft without running it. Start a fresh, uncached import scan only on request and submit selected candidate ids with independent secret and version decisions. Show disabled results.

**Account-owned servers (R1540).** Keep the account id on each inventory row.
Route account access, disconnection and reconnect to the owning integration.
Only standalone entries offer direct configuration, consent, sign-in and removal.
Keep start, stop, restart, logs and tool decisions available. Account connection
owns activation and preview for managed entries. Keep standalone preview before enabling.
A server review link resolves the server by id even before inventory paging finishes.

**Managed runtime controls (R1104).** Show the selected source and pin, require source URL, size and directory for install consent, and request confirmation before removal. Subscribe to the returned job and refresh the runtime list on completion. Read the managed-runtime preference from workspace settings.

## 10. Acceptance criteria

R954. Exercise the shared renderer with Playwright, the native window with Electron
and device scope denial through the Core interceptor. Keep a separate integration
check for a producing tool through the production resolver and approval path.

R1820. Exercise HTTP authorization through the in-process desktop client and the
production router. Use a loopback authority and a temporary vault. Check ownership
of the sign-in stream, recovery after restart, review before model dispatch and
the difference between a refresh and a request for wider scope. A completed model
turn alone cannot establish that the peer received a tool call.

R1920. Verify the Core path with an SDK stdio peer. Record handler entry in the
peer so the test distinguishes a skipped resource read from a discarded response,
and a revoked action from a suppressed result. Require the actual model request,
message block, window-scoped mount and tainted nested approval to agree on the
producing tool and its permitted audience. The native bootstrap and trusted
gesture source remain separate renderer and Electron checks.

Each criterion carries where it runs (L28): `linux-ci`, `macos-ci`, `windows-ci` or `manual`.
Criteria not verifiable on Linux CI are marked so.

1. A stdio server created with `npx -y pkg` is stored as `launch_kind='npm'` with an exact version,
   integrity and `lock_hash`; the review install runs with `--ignore-scripts`; no server process
   starts until `mcp.consent` with the current hash. `linux-ci`
2. Spawning never goes through an implicit shell: a draft whose command is `bash -c '…'` is
   accepted only with the `mcp.consent.runs_shell` statement in its consent summary, its argv is
   passed unchanged, and editing the script string re-enters `needs-consent`. `linux-ci`. On
   Windows an npm `.cmd` shim is resolved to `node <script>` from the shim, and another `.cmd`
   receives its arguments only through `KODA_ARG_n` variables so an argument containing `&` or `%`
   runs nothing. `windows-ci` (not verifiable on Linux CI)
3. The child environment of a test server equals the L03 §5.5 MCP-consumer list plus its declared
   keys; a parent variable `AWS_SECRET_ACCESS_KEY` is absent. `linux-ci`
4. Changing args after consent sets the server to `needs-consent` and `mcp.start` fails with
   `mcp.consent_required`; changing only an env value does not. `linux-ci`
5. A fixture server that changes a tool description causes state `changed`, removes the tool from
   the next model step, emits one `mcp.tools_changed` and one inbox item. `linux-ci`
6. A server that exits 5 times within 10 min reaches `failed`; backoff delays follow §4.2 within
   ±20 %. `linux-ci`
7. The fake OAuth server flow: 401 → PRM → AS metadata → CIMD client (catalogue-bound issuer) →
   loopback callback on port 47613 → token; the authorization request carries
   `code_challenge_method=S256` and `resource=<canonical URI>`. A redirect with the name `localhost`
   reaches the same listener, which refuses every other `Host`. `linux-ci`
8. With CIMD unsupported and `registration_endpoint` present, DCR is used with
   `KODA_OAUTH_REDIRECTS`; a second account of the same server reuses it; a second server on another
   origin of the same issuer registers its own client. `linux-ci`
9. A callback with a wrong `state` is answered 400, stores no token and leaves the flow in
   `awaiting-browser`; a valid callback afterwards completes it. A wrong `iss` fails with
   `mcp.oauth_issuer_mismatch`. `linux-ci`
10. A JWT access token of a user-added server whose `aud` lacks the resource is rejected with
    `mcp.oauth_audience_mismatch`, and one of a catalogue entry is taken as it is;
    AS metadata whose `issuer` differs from the discovery issuer fails with
    `mcp.oauth_issuer_mismatch`. `linux-ci`
11. A grant's token is never sent to a different origin (test server B receives no Authorization
    header after A authenticated), and no token value appears in any event, log line or session
    event (secret scan test). `linux-ci`
12. Refresh is single-flight: 10 concurrent 401s trigger exactly one refresh request. `linux-ci`
13. Removing a server calls the revocation endpoint and the RFC 7592 delete for its DCR client;
    `McpPort.revokeAll()` revokes every grant and returns the failures. `linux-ci`
14. With MCP tool definitions above the L08 §5.8 threshold the session gets `tool_search` instead
    of inline definitions, and loading a found tool does not start its server until it is called.
    `linux-ci`
15. A CLI runtime session's MCP config contains only the `koda` bridge; an MCP tool called through
    it reaches the fixture server, and no server secret value appears in the CLI's environment or
    argv. `linux-ci`
16. A form elicitation with a field named `password` (or `format: password`) shows no form, sends
    `decline` to the server and returns `mcp.elicitation_sensitive` to the run; a pending
    non-sensitive elicitation puts the run in `waiting_input`, not `held`. A form with fields
    "shipping address" and "passenger name" is shown. `linux-ci`
17. With `labs.mcpApps` on, an MCP App frame is served from a unique `koda-frame://` origin with
    the §5.13 CSP; a `fetch` to an undeclared domain, a `location` change and a
    `new RTCPeerConnection()` inside it all fail; a `tools/call` for another server's tool fails
    with `mcp.app_tool_foreign` and one without a recent gesture with `mcp.app_gesture_required`.
    `linux-ci` (Electron e2e)
18. With `labs.mcpApps` off, a tool with `_meta.ui.resourceUri` yields its text result and the
    `mcp.app_available_off` notice and no `resources/read` is sent. With it on, a paired device with
    scope `chat` renders the block inside `frame.html` in an iframe whose `sandbox` lacks `allow-same-origin`
    and whose document starts with the CSP meta; a `fetch` to an undeclared domain fails, and
    `mcp.appToolCall` from that device follows the same-server and gesture rules; a device with
    scope `read` gets `rpc.forbidden`. `linux-ci` (Playwright on the PWA)
19. Import scan of fixture Claude, Codex and Cursor files yields candidates with correct flags;
    applying creates disabled servers and leaves the source files byte-identical. `linux-ci`
20. Registry search with the network off returns the cached page and its age. `linux-ci`
21. `mcp.createServer`, `mcp.consent`, `mcp.applyImport` and `mcp.installRuntime` called with a
    `device:` principal fail with `rpc.forbidden` (`reason: 'local_only'`). `linux-ci`
22. Enabling a consented server calls `previewTools` (one start, one `tools/list`); enabling with that
    `toolsHash` approves exactly those tools; a tool added by the server afterwards is `pending`.
    `linux-ci`
23. With `auto_accept_tool_changes=1`, a description change that keeps the derived classes is
    auto-approved and logged; one that adds `delete` becomes `changed`. `linux-ci`
24. A `binary` server whose argv names a script file re-enters `needs-consent` when that script's
    content changes. `linux-ci`
25. A pypi server installs from hashed requirements; tampering with the stored requirements makes
    reinstall fail with no retry. `linux-ci`
26. With no `node` on `PATH`, starting an npm server fails with `mcp.runtime_missing` (`node`,
    `offerManaged: true`) and no process is spawned with `ELECTRON_RUN_AS_NODE`; after
    `mcp.installRuntime({ kind: 'node' })` against a fixture download server the server starts on
    `<MCP root>/runtime/node-<v>/`. `linux-ci`
27. For a user-added server whose AS issuer is on another registrable domain, no browser opens until
    `mcp.confirmAuthIssuer`. `linux-ci`
28. A request to the loopback listener without the flow's `state` does not close it. `linux-ci`
29. `McpPort.callInternal` succeeds for an approved read-only tool, fails with
    `mcp.internal_call_refused` for a tool with class `write`, and is rate-limited to 60 per minute.
    `linux-ci`
30. A shared stdio server receives `roots` equal to the union of its two sessions' directories and a
    `roots/list_changed` notification when one session ends. `linux-ci`
31. The sandbox switch reports `userns_restricted` when bubblewrap cannot create a user namespace
    (fixture that denies it). `linux-ci`; Seatbelt confinement of a sandboxed server (writes outside
    its data dir fail) `macos-ci` (not verifiable on Linux CI); the real Ubuntu 24.04 behaviour
    `manual` (L28 checklist).
32. A remote-core run bundle contains only servers whose `host_id` is the run's host; an HTTP
    server's token is absent from it, and a host server's `secret://` env value is absent from the
    bundle and from the host's disk, reaching the host only through `hostlink.runs.credentials`
    (L24b §10 #34). `linux-ci` (M10)
33. A stdio server of kind `npm`, `pypi` or `oci` with `host_id` set installs on the fake host with
    the same pins and integrity checks as locally (L24b §5.34) and starts there; a `binary` server
    on a host whose file changed on the host since review moves to `needs-consent` at its next
    start; a server on an agentless host runs in L24b streaming mode (no `.in`/`.out` files); an
    HTTP server used by a remote-core run is called through `home.mcp.call` and its token never
    reaches the host. `linux-ci` (M10)
34. Managed runtime: a fixture archive whose SHA-256 differs from the pin fails with
    `mcp.runtime_verify_failed`, leaves no directory and is not retried with that pin; a new pin in
    the same major installs without a dialog and the old directory is deleted once unused; a new
    major asks for consent again; `mcp.removeRuntime` stops the servers using it. `linux-ci`
35. With `mcp.runtime.preferManaged` off and a system `node` 22 present, no download happens; with
    it on, the managed runtime is used. `linux-ci`
36. OAuth requests under the SSRF guard (edge5#8): a fixture server whose 401 names
    `resource_metadata="https://169.254.169.254/x"`, or whose PRM names an authorization server on
    `http://10.0.0.5:8080/` (scheme, address and port rules all fail), fails with
    `net.ssrf_blocked`, no confirmation is offered and the network spy records no request to that
    address; a DCR `registration_endpoint` on a link-local address is refused the same way; a
    loopback server at `http://127.0.0.1:<port>` whose AS metadata lives on that same origin
    completes the flow (the same-origin exemption). A user-added server whose AS is
    `https://10.0.0.5/`, a public host on `:8443`, or `https://10.0.0.5:8443/` (address and port
    rules both fail) stops in `confirming-issuer` with
    `reason = 'private_origin'` and the network spy records no request to that origin; after
    `mcp.confirmAuthIssuer` the origin is in `oauth_allowed_origins_json`, `config_hash` changed, and
    the flow completes; the origin is exempt for that server only (a second server with the same
    issuer stops at `confirming-issuer` again); an AS on `169.254.169.254` is never offered for
    confirmation. `linux-ci`
37. Secrets in args and URLs: importing a fixture Claude config whose args hold a canary connection
    string `postgres://u:CANARY@db/x` and whose HTTP server URL carries `?key=CANARY2`, with "import
    values" ticked, leaves neither canary in `koda.db`, in `mcp.getServer` called by a `device:`
    principal, in `McpServer.endpoint`, in the consent summary, in the server log or in a remote-core
    run bundle; the server starts with the canary in its argv; without "import values" the values
    are dropped and the server shows "set this value". `linux-ci`
38. Scheme allow-list: a fixture AS whose `authorization_endpoint` is `file:///tmp/x` (or `smb://h/x`)
    fails the flow with `mcp.oauth_metadata_invalid` and the fake main receives no
    `os.openExternal` call; a URL elicitation with a `file:` URL is declined with no block shown; an
    `https:` URL elicitation shows a `decision` block and nothing is opened until "Open in browser"
    is pressed. `linux-ci`
39. Tool-definition flaps (§4.3): a `changed` tool whose server serves the approved definition again
    is `approved` without review; a tool rejected at hash H that is removed and reappears with H is
    `rejected` with no new inbox item; a different hash makes it `pending`. `linux-ci`
40. An elicitation raised during `mcp.previewTools`, `mcp.testDraft` or `McpPort.callInternal` is
    answered `cancel` at once and the call returns `mcp.elicitation_expired`. `linux-ci`
41. An `oci` server with env key `API_KEY` is started with `-e API_KEY` (name only) and the image by
    digest with `--network none`; the fake `docker` records an argv that contains no secret value.
    `linux-ci`
42. The token exchange and every refresh request carry the `resource` of the authorization request; a grant left in
    `refreshing` by a killed Core is `valid` after restart and the next call refreshes it once.
    `linux-ci`
43. Further guarantees: a `403 insufficient_scope` during a call puts the run in `waiting_input`
    with a step-up sign-in request, also when a CLI made the call, and the person has ten minutes
    for it whatever the time limit of the call (R5859); the L09 kill switch moves every running server to `stopped`;
    `mcp.testDraft` for a stdio draft returns the consent summary and spawns nothing before the user
    confirms it; a static header value is sent to the configured origin and absent from a request to
    any other origin (including the AS). `linux-ci`
44. The recorded public metadata of every vendor of the catalogue that signs in with a browser
    (`test/fixtures/mcp-oauth/recorded.json`, from 2 January 2027) passes discovery, gives the
    vendor's own `resource` name and asks for the scopes that the vendor names. `linux-ci`
45. An AS without `none` registers Koda with a secret: the secret is in the vault alone, goes out the
    way that the AS lists, and renews the grant. Tokens with `:`, `"Bearer "`, a lower-case
    `bearer`, `null` fields and an `expires_in` in quotes connect. The request to an API outside MCP
    has no `resource`. `linux-ci`
46. A refresh that meets a timeout, a 5xx or `temporarily_unavailable` leaves the grant `valid`, and
    `invalid_grant` expires it. A grant of a one-flow registration can be refreshed. A refusal at the
    registration, at the sign-in page or at the exchange ends with the code of that step and a
    reason from the closed list, and the vendor's own text appears nowhere. `linux-ci`
47. A server that answers `server/discover` with 404, 405 or 500 and then `initialize` with
    `2025-03-26` connects; a server that answers `initialize` that way does not. `linux-ci`

## 11. Open contract additions

Everything below is in the code since the freeze of M11 (checked name by name on 31 December 2026). The
list stays as the record of where each part came from. What could not be verified against a vendor or a
real machine is in `docs/testing/verify-log.md`. A new request goes here until its owner has taken it.

Applied: L02 §11 (§2.4 uses the MCP root and `logs/mcp/` rows of L02 §5.1). The requests this
document made of L03 (§5.5 MCP stdio temp dirs; §5.10 MCP App `connect-src`, frame navigation and
media rules, the one exported `frameCsp`), L18 §2.6
(`mcp.runtime_installed`, `mcp.runtime_failed`), L26 (`mcp.runtime.preferManaged`) and L02 (wipe
removes and backups exclude `<MCP root>/runtime/`) are satisfied there.

Round 8 requests, satisfied by their owners (closing pass): L03 §5.10 owns and exports the single frame bootstrap (WebRTC constructors
removed) used by `koda-frame:`, `koda-artifact:` and both device renderers, and L03 §5.8 the
renderer-session proxy and WebRTC IP-handling rows (storage-secrets #7); L15 §5.13 only links. L03
§5.12 owns the external-URL scheme allow-list this document uses (§5.8,
§5.11) and L01 §3.6 applies it in `os.openExternal`; L03 §5.11 row `mcp-oauth` adds "and origins
the user confirmed for that server (L15 §5.8 `oauth_allowed_origins_json`; never link-local or
metadata addresses)" and its Headers row excepts `mcp-oauth`, which sends only what L15 §5.8
defines (form bodies, a BYO client secret, the RFC 7592 registration token); L08 §5.3 step 3
recomputes `mcp` classes from `mcp_tools` (§5.7).

### Contracts (coordinator, at the owning milestone)

- New `MessageBlock` `{ type: 'mcp-app'; serverId; resourceUri; frameBlobId; toolCallId? }`;
  constant `KODA_OAUTH_REDIRECTS`.
- Retire `mcp.shell_refused`, `mcp.shim_refused`, `mcp.host_kind_unsupported` and the
  `mcp.app_not_supported` key (R58); add error codes `mcp.runtime_download_failed`,
  `mcp.runtime_verify_failed`, `mcp.oauth_metadata_invalid`; the `McpServerDraft` arg entry
  `string | { secret: true, secretFormId }` and the stored `{ ref }` form; the `confirming-issuer` item
  field `reason: 'cross_domain' | 'private_origin'`; message key `mcp.oauth.private_issuer_risk`; param `offerManaged` on `mcp.runtime_missing`; procedures
  `mcp.installRuntime`, `mcp.removeRuntime`, `mcp.listRuntimes`, `mcp.runtimeJob`;
  `mcp.appToolCall` becomes remote-allowed with scope `chat`; message keys
  `mcp.consent.runs_shell`, `mcp.app_available_off`; `storage.stats` fields `mcpBytes` and
  `runtimeBytes` (L02 §5.1).
