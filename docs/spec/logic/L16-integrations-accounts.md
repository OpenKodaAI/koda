# L16 — Integrations and accounts

Milestone M5 (Telegram bridge behaviour M7). Module `src/core/integrations`. Depends on L02
(storage), L03 (vault, Secure Form), L09 (grants feed the guardrail decision), L12 (skills shipped
with integrations), L15 (MCP client, OAuth engine, consent, namespacing). L20 consumes the GitHub
and GitLab accounts for forge work and push credentials.

## 1. Purpose and scope

Covers:

- The **declarative integration catalogue**: a versioned JSON file bundled with the app, where each
  entry is a **native connector** (GitHub, GitLab, the Telegram bridge) or a **remote/local MCP
  server + skills + listing text**.
- The exact, feasible auth path of **every** integration the UI lists, for an open-source desktop
  app with no Koda backend, chosen in R64's order of preference (vendor remote MCP with DCR/CIMD,
  public-client PKCE, device flow, bring-your-own OAuth app, personal token). Nothing the UI lists
  is hidden (§5.2, R64).
- The **native connector** contract for integrations whose vendor offers no usable MCP server
  (§5.12), and the chat bridges (Telegram, Discord, WhatsApp).
- Which credential each integration offers for **event access** and how the account supplies it to
  the L18 intake (§5.13, R69).
- Who hosts the CIMD document and what it contains (§5.3).
- Connect flows (new, add account, reconnect), the multi-account model, token refresh and expiry,
  granted scopes, the per-account activity log, disconnect with revocation, derivation of the
  `Integration` summary fields, and agent tool grants.

Does not cover: MCP transport, OAuth protocol steps and tool hashing (L15); how a grant becomes
`allow | ask | deny` (L09); forge API use (L20); inbound Telegram messages as conversations or
triggers (L18, L19); event delivery, cursors and dedup (L18 §5.7, which this document feeds with
credentials and the m5-verify records); knowledge sync from connected sources (L13).

Screens served: Integrations page (catalogue, rows, filters, search including account names and
handles), integration drawer (Accounts, Agents, Permissions, Activity), connect dialog (three
steps), Integrations side panel ("needs attention" accounts), Settings → Integrations summary,
Settings → Git profile account picker (via L20), agent editor tool grants.

## 2. Data model

### 2.1 Catalogue (bundled file, not a table)

`resources/catalogue/integrations.json`, validated by a Zod schema in `src/contracts` at build time
and at boot. It changes only with app releases (signed updates, L29); there is no remote refresh,
so no unsigned data can add endpoints. The build and Core use `IntegrationCatalogueSchema`. Keep release entries and
runtime views distinct. The former use lowercase delivery names and may omit an unregistered
public client id, making that method unavailable. URL templates must resolve to reviewed
destinations. Client fields identify form slots and contain no values. Duplicate keys,
unknown scope references and a non-loopback HTTP endpoint are invalid. The catalogue is the
authority for connector policy. A completed reconnect reports `integrations.account_exists` as
a notice. A token method can declare extra header names mapped to field names, with no
credentials in the release file. The Telegram bridge alone takes the token through a
fixed bot API path. This choice accepts no header, URL template, prefix or extra field
and no other connector may opt in. Build the request inside Core and never record
the credential-bearing URL (R732). A preview suppression policy may set companion arguments.
Docker's system launch identifies the installed Docker executable. It still requires local
resolution, hashing and consent under L15. The release does not claim a universal digest
for an owner-installed binary (R730). Schema (abridged):

```ts
{ version: number;                         // monotonically increasing, e.g. 3
  entries: {
    id: string; name: string; brand: string; category: IntegrationCategory;
    description: string;                   // English fallback; renderer translates by id (use-catalog-text)
    recommended?: boolean;
    kind: 'native' | 'remote-mcp' | 'local-mcp' | 'bridge' | 'link';
    connector?: 'github' | 'gitlab' | 'bitbucket' | 'telegram' | 'discord' | 'whatsapp'
              | 'google' | 'postgres' | 'trello' | 'dropbox' | 'microsoft' | 'zoom' | 'shopify' | 'vercel'
              | 'intercom-rest';                             // kind native | bridge (§5.12)
    native?: { apiHosts: string[];                           // the only hosts its client may call
               tools: { name: string; scope: string; classes: RiskClass[] }[] };  // §5.12
    link?: { target: 'automations.webhookTrigger' };         // kind link: a card, no accounts
    events?: { source: string;                               // L18 §5.7.1 source id
               credential: 'account' | 'api' };              // §5.13
    regions?: { id: string; label: string; mcpUrl?: string; apiBase: string }[];  // §5.2 (Intercom, Datadog)
    mcp?: { url?: string;                                    // remote-mcp, or loopback for local-mcp
            servers?: string[];                              // extra URLs sharing one credential
            launch?: { kind: 'npm' | 'pypi' | 'binary'; name: string; version: string;
                       integrity: string; args: string[]; envKey?: string };   // local-mcp
            toolPrefix?: string[] };                         // tool filter when servers are shared
    auth: AuthMethod[];                     // ordered; first available is the default (§5.1)
    identity: { tool?: string; map?: Record<'id'|'name'|'handle'|'avatar', string> } | 'native' | 'ask';
    scopes: { id: string; label: string; description: string; risky?: boolean;
              access: 'read' | 'write'; oauthScopes?: string[]; tools: string[];   // glob patterns
              riskClasses?: RiskClass[]; defaultEnabled: boolean }[];
    toolPolicy?: { match: string;           // glob on the server's tool name
                   classes?: RiskClass[];   // added to L15 §5.7 (can only raise): 'send', 'spend', 'publish', …
                   readOnly?: boolean;      // true drops the annotation-derived 'write' (bundled data is trusted)
                   taints?: boolean;        // result taints the run (default true, L09)
                   recipientArgs?: string[] // argument names holding recipients, for L09 recipient rules
                   replyTool?: boolean      // the account's "reply in place" tool (L09 §5.6.4)
                   suppressPreview?: { arg: string; value: unknown }  // the vendor's "no unfurl / no
                                            // link preview" argument, set on tainted sends (L09 §5.2 step 10a)
                 }[];
    skills?: string[];                      // built-in skill ids installed with the integration (L12)
    multiAccount: boolean;                  // false for "this computer" entries
    gate?: 'm5-verify';                     // see §5.2
    delivery: 'm5' | 'm6' | 'm7';           // milestone the entry ships in (§5.2); never 'cut'
    verification?: 'verified' | 'failed' | 'unverified';
    verifiedMethod?: number;               // zero-based index into the original auth array, §5.2
    evidence?: string;                      // path under docs/research/ of the verification record (§5.2)
  }[] }
```

`toolPolicy` answers L08 and L09: per-tool classes (including `send`, `spend`, `publish`), taint
and read-only flags, recipient arguments, the `replyTool` flag and `suppressPreview` live in the
catalogue entry. `suppressPreview` names the argument that turns off the receiving service's link
unfurling and attachment previews (Slack `unfurl_links`/`unfurl_media` false, Discord the
`SUPPRESS_EMBEDS` flag, Teams and mail: none exists, so the entry omits it); the send tool sets it
whenever the calling session is tainted, so a pre-authorised send cannot leak through a preview
fetch (core4#12; L09 §5.2 step 10a decides which tainted sends are pre-authorised at all); the
integration key is the exposed tool-name prefix (`<integration-key>__<tool>`, L08 §5.1). L16 writes
one L08 `tool_definitions` row per exposed tool (`origin = 'integration'`, classes and `taints`
resolved as in §5.5). The first matching `toolPolicy` row applies; tools without
one get L15 §5.7 classes plus their scope's `riskClasses`.

`AuthMethod` is one of `{ type: 'oauth-mcp' }` (L15 discovery; client registration in L15 §5.8's
order: pre-registered → CIMD → DCR → BYO),
`{ type: 'device', clientId, scopes }`, `{ type: 'oauth-pkce', clientId, authorizeUrl, tokenUrl }`,
`{ type: 'byo-oauth', guideUrl, manifest? }`, `{ type: 'token', header, prefix, guideUrl }`,
`{ type: 'secret-url' }`, `{ type: 'connection-string', envKey }`, `{ type: 'cli', binary: 'gh' |
'glab' }`, `{ type: 'none' }`, and for native connectors `{ type: 'authorize-token', authorizeUrl,
keyOwner: 'koda' | 'byo' }` (Trello's key-and-token authorisation, §5.2) and `{ type:
'client-credentials', tokenUrl, fields }` (an account-level app that mints its own short tokens,
e.g. Zoom Server-to-Server). `oauth-pkce` and `byo-oauth` accept `extraParams` (e.g. Google's
`access_type=offline`, Dropbox's `token_access_type=offline`).

Two optional parts say how a vendor takes a client (ADR 0218). `registration: 'cimd'` on
`oauth-mcp` marks a vendor that lists a registration endpoint and still admits only published or
reviewed clients. `redirectHost: 'localhost'` on `oauth-pkce` and `byo-oauth` is for a vendor that
refuses the address `127.0.0.1` in a redirect. The steps to a credential or to an own app are not in
the catalogue (§5.1.1).

### 2.2 Tables

R2210. The mock follows the same grant projection as the signed store. An
active edit retains the current account links or selects the default if one
exists. Duplication keeps only the source links, including an empty selection,
and skips bridges. Disabling a grant removes its links and resets its flags.
Omitted integrations and unchanged grants produce no grant change.

`integration_accounts`

| Column                                         | Type    | Null           | Default       | Notes                                                                                                                                                                            |
| ---------------------------------------------- | ------- | -------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                           | TEXT PK | no             |               | `acc_<ulid>`                                                                                                                                                                     |
| `integration_id`                               | TEXT    | no             |               | catalogue id                                                                                                                                                                     |
| `external_id`                                  | TEXT    | no             |               | stable id from identity (user/workspace id); `local` for single-machine entries                                                                                                  |
| `name` / `handle`                              | TEXT    | no             |               | from identity or typed by the user                                                                                                                                               |
| `avatar_blob_id`                               | TEXT    | yes            |               | avatar fetched once through the Core (L14 blob); never a remote URL in the view                                                                                                  |
| `base_url`                                     | TEXT    | yes            |               | GitHub Enterprise / GitLab self-managed / Datadog site                                                                                                                           |
| `auth_method`                                  | TEXT    | no             |               | `AuthMethod.type` used                                                                                                                                                           |
| `grant_id`                                     | TEXT    | yes            |               | FK `mcp_oauth_grants.id` (L15) for OAuth methods                                                                                                                                 |
| `secret_ref`                                   | TEXT    | yes            |               | `secret://…` for token / secret URL / connection string / bot token                                                                                                              |
| `client_id`                                    | TEXT    | yes            |               | FK `mcp_oauth_clients.id` for device / PKCE / BYO                                                                                                                                |
| `granted_scopes`                               | TEXT    | no             | `''`          | space-separated, as returned by the service                                                                                                                                      |
| `status`                                       | TEXT    | no             | `'connected'` | `connected` \| `expired` \| `error`                                                                                                                                              |
| `status_reason`                                | TEXT    | yes            |               | `token_rejected`, `refresh_failed`, `missing_scope`, `sso_required`, `suspended`, `cli_logged_out`, `token_expiring`, `vendor_auth_changed`, `secrets_unreadable`, `unreachable` |
| `expires_at`                                   | INTEGER | yes            |               | for tokens with a known expiry (GitLab PAT, OAuth refresh limit)                                                                                                                 |
| `allow_on_hosts`                               | INTEGER | no             | 0             | bool; lets a non-expiring credential of this account travel to remote-core host runs (§5.11); local-only                                                                         |
| `api_secret_ref`                               | TEXT    | yes            |               | `secret://…` of the optional API credential beside an MCP sign-in, used only for L13 reads, event access and L17 sync (§5.13)                                                    |
| `api_scopes`                                   | TEXT    | no             | `''`          | permissions the API credential's probe reported (space-separated; empty when the vendor does not report them)                                                                    |
| `region`                                       | TEXT    | yes            |               | `regions[].id` for vendors with regional endpoints (Intercom, Datadog)                                                                                                           |
| `is_default`                                   | INTEGER | no             | 0             |                                                                                                                                                                                  |
| `connected_at` / `last_used_at` / `checked_at` | INTEGER | no / yes / yes |               |                                                                                                                                                                                  |

Indexes: `UNIQUE(integration_id, external_id, IFNULL(base_url,''))`,
`UNIQUE(integration_id) WHERE is_default = 1` (partial), `(status)`.

**Grant ownership (R574).** Insert the account, insert its grant, then link the
account to that grant and client within one write transaction. The grant's
account, id and client must match that same account's reciprocal link at commit.
A registration may be shared. A token set has only one owner. A server belonging
to an integration uses the account's grant. Standalone servers own their own.
A host obligation can outlive its account only while revocation is owed.
The host port checks identity until the hosts table exists in M10.

`integration_connection_details(account_id TEXT PRIMARY KEY FK ON DELETE CASCADE,
method_index INTEGER, fields_json TEXT)` stores the selected method position and a unique
map of field names to vault references. Keep the mapping until disconnect, independent
of form retention, and replace it on reconnect. Check method compatibility and ownership
before resolving a reference (R737, ADR 0083).

`integration_account_agents(account_id TEXT FK ON DELETE CASCADE, agent_id TEXT FK agents ON DELETE
CASCADE, PRIMARY KEY(account_id, agent_id))` — agents allowed to act through one account. A
`bridge` entry's account has exactly one agent (the agent the chat bridge talks to, L18 §5.14);
`setAccountAgents` with more than one id for it fails with `integrations.bridge_single_agent`.

`integration_grants(integration_id TEXT, agent_id TEXT FK ON DELETE CASCADE, access TEXT
'off'|'read'|'write' DEFAULT 'off', ask_first INTEGER DEFAULT 1, reply_in_place INTEGER DEFAULT 0,
mac TEXT, updated_at INTEGER, PRIMARY KEY(integration_id, agent_id))` — the per-agent access level
the drawer and the agent editor show; the source of `Agent.tools` (L10 view). `reply_in_place` = 1
lets a call that satisfies L09 §5.6.4 (a reply in the delivering thread) skip the `ask_first` step
(L09 §5.2 step 12) and changes nothing else (core4#4); it is set only from `local-desktop`, in the
dialog that sets `audience = anyone` and in the automation editor for event triggers, after the
statement `guardrails.reply_in_place_risk`. `mac` is the row MAC of L03 §5.14 over the key
`(integration_id, agent_id)` encoded by the generated `grant_key` as a compact JSON array of these two strings (ADR 0055) and the covered columns, with the row's version, written in the same
transaction as every change (R74) by L03 §5.14's write protocol: the owner awaits
`vault.prepareCovered(changes)` before its `db.write` and signs inside it with
`vault.rowMac(…, tx, ticket)`. A system delete or revocation of a row (an agent deleted, the last
account of the integration removed) that cannot be signed because the vault is not `unlocked`
writes L03's revocation overlay (`guardrail_narrowings` with `col = '*'`, `value = 'revoked'`, L03
§5.14 item 1) and never fails `vault.locked`.
**Covered columns and their defaults** (L03 §5.14 registry entry `integration_grants`, kind
`default`): `access` (`off`), `ask_first` (1), `reply_in_place` (0). A write that widens any of them
while the vault is not `unlocked` fails `vault.locked`; a narrowing (lower access, `ask_first` on,
`reply_in_place` off) is accepted then as a row of L03's overlay `guardrail_narrowings`, applies at
once and is merged and signed at the first cache build while unlocked (L03 §5.14 item 1). A row found
`unsigned`, with a bad MAC or with a version older than the anchor's is reset to the narrower of
the found values and the defaults and reported (`row_mac.invalid`); unlock never signs a row as
found (R74, core4#1). `import.sanitize` applies the same reset (L02 §5.10).

`integration_scope_policy(integration_id TEXT, scope_id TEXT, enabled INTEGER, PRIMARY
KEY(integration_id, scope_id))` — rows only where the user changed the catalogue default.

`integration_activity`

| Column               | Type    | Null | Notes                                                                                     |
| -------------------- | ------- | ---- | ----------------------------------------------------------------------------------------- |
| `id`                 | TEXT PK | no   | `iac_<ulid>`                                                                              |
| `account_id`         | TEXT    | no   | FK ON DELETE CASCADE                                                                      |
| `integration_id`     | TEXT    | no   | denormalised for the drawer query                                                         |
| `agent_id`           | TEXT    | yes  | null for user or system actions (connect, refresh, L13 sync through `callInternal`)       |
| `run_id`             | TEXT    | yes  | link to the run (L06)                                                                     |
| `tool`               | TEXT    | yes  | exposed tool name                                                                         |
| `action_key`         | TEXT    | no   | message key, e.g. `integration.activity.tool_call`, `integration.activity.refresh_failed` |
| `action_params_json` | TEXT    | no   | `{ tool, title, target? }`; never arguments' secret values                                |
| `result`             | TEXT    | no   | `success` \| `failure` \| `pending`                                                       |
| `at`                 | INTEGER | no   |                                                                                           |

Index `(integration_id, at DESC)`, `(account_id, at DESC)`. Retention: newest 500 rows per account
and at most 90 days (pruned daily by the L18 maintenance job).

`integration_host_grants` — which autonomous hosts (L24b §5.33) hold a credential of this account
and how (§5.11, R79, edge4#11). Recorded on the desktop so a grant can be pushed again while owed,
reported owed, and revoked at the vendor even when the host is gone.

| Column                     | Type    | Null | Notes                                                                                                                                                                                                                    |
| -------------------------- | ------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`                       | TEXT PK | no   | `ihg_<ulid>`                                                                                                                                                                                                             |
| `account_id`               | TEXT    | yes  | FK ON DELETE SET NULL; null only on a `revoke_owed` row that outlived its account's disconnect (§5.7)                                                                                                                    |
| `integration_id`           | TEXT    | no   | catalogue id, denormalised at insert (the row may outlive the account)                                                                                                                                                   |
| `account_label`            | TEXT    | no   | `name · handle` of the account, denormalised at insert, shown in `HostOwedView` after the account is gone                                                                                                                |
| `host_id`                  | TEXT    | no   | A host, without a foreign key (R4477): the owner checks it; `UNIQUE(account_id, host_id, credential) WHERE status <> 'revoked' AND account_id IS NOT NULL`                                                               |
| `kind`                     | TEXT    | no   | `oauth-grant` \| `copy`                                                                                                                                                                                                  |
| `credential`               | TEXT    | no   | `sign-in` \| `api`: what of the account it is about. The separate API credential (§5.13) has a `copy` of its own (R5132)                                                                                                 |
| `vault_ref`                | TEXT    | no   | the host-vault ref (L24b `host_vault_index.ref`)                                                                                                                                                                         |
| `revoke_secret_ref`        | TEXT    | yes  | `oauth-grant` only: `secret://…` holding the grant's **initial** refresh token (and the client registration it was issued to); used only for the owed first push and for revocation                                      |
| `revocation`               | TEXT    | no   | `endpoint` (revoking the initial refresh token revokes the grant's whole token family, per the vendor's m5-verify record) \| `manual` (it does not: the vendor's revoke link is shown) \| `none` (`copy`: rotation link) |
| `status`                   | TEXT    | no   | `push_owed` \| `active` \| `needs_reauthorize` \| `revoke_owed` \| `revoked`                                                                                                                                             |
| `created_at`, `updated_at` | INTEGER | no   |                                                                                                                                                                                                                          |

A row that reaches `revoked` after its account was disconnected is deleted; rows of a live account
keep `revoked` for audit until the account goes. The credential value itself is never in this table: a `copy` is the account's own secret pushed
from the vault; an `oauth-grant`'s live refresh token exists only in the host vault, and the desktop
keeps only the initial one under `revoke_secret_ref`.

**PostgreSQL transport.** `integration_postgres` stores the account primary key
(`account_id`, cascading on account deletion), `secret_ref`, canonical `host`,
`port`, `tls`, nullable `risk_accepted_at`, `timeout_seconds` (1–300, default 30),
nullable `role_can_write` and `mac`. Treat these as one L03 signed grant.
Match the exact account, destination and credential before connecting. Missing,
revoked or invalid grants require reconnection. The privilege probe informs the
user. Agent writes still require L09 and the signed integration grant (R2348).

Connect flows are in memory only (`flowId`, mode, method, state, PKCE verifier, deadline).

## 3. Contract

Only `startConnect` with `id: 'postgres'` and `method: 'connection-string'` accepts
`input.postgres`. The optional fields are `tls`, `timeoutSeconds` and
`risk: { host, port, tls }`. An acknowledgement names the exact weaker TLS mode.
Core compares the canonical destination from the secure form with the acknowledgement
before connecting. The public account may show `postgres: { tls, timeoutSeconds,
roleCanWrite }`. A null role probe means unknown (R2351).

The 0.6.0 boundary uses the L01 command envelope and sequenced flow frames. Catalogue rows
identify connector kind, delivery milestone, availability and verification independently.
An optional needs-client step delegates client provision to the referenced MCP flow. A completed
flow may include the reviewed tool previews. Inventory requires device scope `read`, mutations
`manage` or a stricter tag listed below. A missing access row cannot prove a reduction. Recheck
both membership and grant reductions inside the write transaction against current state.
Host grants use the `ihg` id prefix. See R575–R576.

### 3.1 Queries

| Name                          | Input                                              | Output                                                                                            | Principal      | Errors                   |
| ----------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------- | -------------- | ------------------------ |
| `integrations.list`           | `{}`                                               | `Integration[]` — whole catalogue with summaries (bounded by catalogue size, ≤ 100, so not paged) | remote-allowed | —                        |
| `integrations.get`            | `{ id }`                                           | `Integration` + `methods: ConnectMethod[]` + `grants: {agentId, access, askFirst}[]`              | remote-allowed | `integrations.not_found` |
| `integrations.listActivity`   | `{ integrationId, accountId?, cursor?, limit≤50 }` | page of `IntegrationActivity`                                                                     | remote-allowed |                          |
| `integrations.connectMethods` | `{ id, mode }`                                     | `ConnectMethod[]` (`type`, `available`, `detected?` e.g. `gh` logged in as `@maya`)               | local-only     |                          |

### 3.2 Commands

Use a setup form for the same client with target kind `integration-connect`. The
connect form names the integration, and a supplemental API credential names the
selected account. Check the purpose and the owner before probing (R741).

| Name                                   | Input                                                                                                                                                                                                                                                                                                                          | Output                                                                          | Principal                                                                                                                                                               | Errors                                                                                       |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `integrations.takeCopied`              | `{ id, method, begin? }` (§5.1.1; local-only)                                                                                                                                                                                                                                                                                  | `{ found: { field, value } \| { field, secretFormId } \| null }`                |
| `integrations.startConnect`            | `{ id, mode: {kind:'new'}\|{kind:'add'}\|{kind:'reconnect', accountId}, method, input? }` — `input` carries non-secret values (client id, base URL) and secret values (token, client secret, secret URL, connection string) only as a `secretFormId` from an L03 Secure Form, claimed for the account with `secrets.claimForm` | `{ flowId }`                                                                    | local-only                                                                                                                                                              | `integrations.method_unavailable`, `integrations.not_found`                                  |
| `integrations.cancelConnect`           | `{ flowId }`                                                                                                                                                                                                                                                                                                                   | `{ ok }`                                                                        | local-only                                                                                                                                                              |                                                                                              |
| `integrations.nameAccount`             | `{ flowId, name, handle }` (when identity is `ask`)                                                                                                                                                                                                                                                                            | `{ ok }`                                                                        | local-only                                                                                                                                                              |                                                                                              |
| `integrations.setDefaultAccount`       | `{ id, accountId }`                                                                                                                                                                                                                                                                                                            | `Integration`                                                                   | remote-with-approval                                                                                                                                                    | `integrations.account_not_found`                                                             |
| `integrations.setAccountAgents`        | `{ id, accountId, agentIds }`                                                                                                                                                                                                                                                                                                  | `Integration`                                                                   | remote-allowed; `accessFor` (L01 §3.2): `local-only` when `agentIds` adds an agent                                                                                      |                                                                                              |
| `integrations.setAgentAccess`          | `{ id, agentId, access, askFirst, replyInPlace? }`                                                                                                                                                                                                                                                                             | `Integration` + grants                                                          | remote-allowed; `accessFor` (L01 §3.2, core3#10): `local-only` when the input widens the stored grant (`off→read`, `read→write`, `askFirst→false`, `replyInPlace→true`) |                                                                                              |
| `integrations.setScopeEnabled`         | `{ id, scopeId, enabled }`                                                                                                                                                                                                                                                                                                     | `Integration` (+ `reconsent: accountId[]` when enabling needs new OAuth scopes) | remote-allowed; `accessFor` (L01 §3.2): `local-only` when `enabled` is true                                                                                             |                                                                                              |
| `integrations.disconnectAccount`       | `{ id, accountId }`                                                                                                                                                                                                                                                                                                            | `Integration`                                                                   | remote-with-approval (confirmed at the desktop, L24)                                                                                                                    |                                                                                              |
| `integrations.disconnectAll`           | `{ id }`                                                                                                                                                                                                                                                                                                                       | `Integration`                                                                   | same                                                                                                                                                                    |                                                                                              |
| `integrations.setAllowOnHosts`         | `{ id, accountId, allow: boolean, challenge? }` (§5.11; turning it on shows the risk text first)                                                                                                                                                                                                                               | `Integration \| { confirmationRequired: true, message, challenge }`             | local-only                                                                                                                                                              | `integrations.not_found`                                                                     |
| `integrations.setApiCredential`        | `{ id, accountId, secretFormId \| null }` (§5.13; null removes it)                                                                                                                                                                                                                                                             | `{ ok, apiScopes }`                                                             | local-only                                                                                                                                                              | `integrations.api_credential_invalid`, `integrations.api_credential_wrong_account`           |
| `integrations.authorizeHost`           | `{ id, accountId, hostId }` (§5.11; opens a connect flow whose grant is recorded in `integration_host_grants` and pushed to the host vault; also the re-authorisation of a `needs_reauthorize` row)                                                                                                                            | `{ flowId }`                                                                    | local-only                                                                                                                                                              | `integrations.host_grant_unsupported`, `host.autonomy_not_installed`                         |
| `integrations.revokeHostGrant`         | `{ id, accountId, grantId }` (§5.11 "Revocation" for one host grant; the drawer's "Hosts" row Revoke)                                                                                                                                                                                                                          | `Integration`                                                                   | local-only                                                                                                                                                              | `integrations.account_not_found`, `integrations.host_grant_not_found`                        |
| `integrations.confirmHostGrantRevoked` | `{ grantId }` (the user confirms a `manual` revocation, or the rotation of a `copy`, at the vendor; `revoke_owed` → `revoked`)                                                                                                                                                                                                 | `{ ok }`                                                                        | local-only                                                                                                                                                              | `integrations.host_grant_not_found`                                                          |
| `integrations.act`                     | `{ messageId, block, ref, action, text? }` (§5.14)                                                                                                                                                                                                                                                                             | `{ ok }`                                                                        | remote-allowed                                                                                                                                                          | `message.not_found`, `db.conflict`, `tool.unavailable`, `guardrail.killed`, `mcp.tool_error` |
| `integrations.checkAccount`            | `{ id, accountId }`                                                                                                                                                                                                                                                                                                            | account view (runs the identity probe)                                          | remote-allowed                                                                                                                                                          |                                                                                              |

### 3.3 Streams

| Name                       | Input        | Items                                                                                                                                                                                                                                                                                                                                                                | Principal  |
| -------------------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `integrations.connectFlow` | `{ flowId }` | `{ state: 'needs-client', authFlowId }`, `{ state: 'opening-browser' }`, `{ state: 'awaiting-user', deviceCode?: { userCode, verificationUri, expiresAt } }`, `{ state: 'exchanging' }`, `{ state: 'probing-identity' }`, `{ state: 'needs-name' }`, `{ state: 'completed', accountId, notice? }`, `{ state: 'failed', error: KodaError }`, `{ state: 'cancelled' }` | local-only |

`deviceCode.verificationUri` (the vendor's `verification_uri_complete` when present, else
`verification_uri`) is sent only after it passed `isOpenableExternalUrl(url, 'server')` (L03 §5.12,
§5.1 "URLs handed to the OS browser"); a URI that fails ends the stream `failed` with
`net.blocked_scheme`.

A `device:` principal calling a `local-only` procedure, or a widening command, gets `rpc.forbidden`
with `params.reason = 'local_only'` (L01 §5.9, R33).

### 3.4 Events

Every command bumps the change feed on `integrations` and `integration:<id>`. Every event payload
carries `actor` = the principal that caused it (L00 §4.2; `system` for refresh and probes), so L18
can set `instruction_source` (L09).

Persisted (catalogued in L18 §2.6): `integration.account_expired` (inbox "needs you", side panel,
triggers) and `integration.account_error`, both `{ integrationId, accountId, reason }`;
`integration.host_grant_changed` (`{ accountId, hostId, grantId, status, actor }`, §5.11; consumed
by L24b's owed list and L25's inbox for `needs_reauthorize`, which has to survive a restart).

Bus-only: `integration.account_connected`, `integration.account_reconnected`,
`integration.account_removed`, `integration.default_changed`, `integration.grant_changed`
(`{ integrationId, agentId, access, askFirst, replyInPlace, actor }`; consumed by L09 and L12),
`integration.scopes_changed`.

Consumed: `mcp.auth_required` (→ account `expired`), `mcp.tools_changed` (integration servers;
batched review, §5.5), `agent.deleted` (cascade), and the session event `tool.finished` with an
`integrationAccountId` (→ activity row, L08 §3.4).

### 3.5 Ports (Core-internal)

Catalogue reads return the validated entry for one stable id. Account transitions, agent
policy and host grants use distinct subsets of the typed service. Both membership and
permission loaders use the current stored row and the permission overlay (R576).

| Port                                                | Used by         | Behaviour                                                                                                                                                                                                                                            |
| --------------------------------------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `getForgeClient(accountId)`                         | L20             | one octokit/gitbeaker instance per account (§5.4); throws `integrations.account_expired` when not `connected`                                                                                                                                        |
| `getForgeCredential({ accountId, protocol, host })` | L20, L13        | The selected native account's credential for the exact Git HTTPS origin and effective port. Use `github.com`, `gitlab.com`, their configured enterprise origins or `bitbucket.org`. A mismatch yields `null`. Never cache outside the vault (R2365). |
| `grantsInTx(tx, agentId, grants[])`                 | L10             | writes `integration_grants` and `integration_account_agents` inside L10's transaction (create, update, duplicate, import, starter team) with the §5.4 consistency rules                                                                              |
| `hasConnectedAccount(integrationId)`                | L12             | true when any account is `connected`                                                                                                                                                                                                                 |
| `revokeAccount(accountId)` / `revokeAll()`          | L02, L26 (wipe) | §5.7 revocation for one or every account, 5 s per account, returns the failures; does not delete rows (wipe does)                                                                                                                                    |
| `accountsFor(integrationId)`                        | L18, L13        | account ids, labels and status for trigger and source pickers                                                                                                                                                                                        |
| `forgeLogins(host)`                                 | L17             | the logins of the `connected` GitHub/GitLab accounts whose forge host is `host` (L17 §5.5 rule 3: "PR by someone else")                                                                                                                              |
| `bridgeUpdates(accountId)`                          | L18             | the inbound loop of a `bridge` account (Telegram long polling, Discord Gateway, WhatsApp webhook) delivers each update to L18's bridge port (L18 §5.14) with the bound agent id; stops on disconnect                                                 |
| `knowledgeReads(accountId)`                         | L13             | `{ changes(scope, cursor?), fetchFile(fileId) }` of the `google` Drive, `dropbox` and `microsoft` connectors (§5.12 "Knowledge reads"); throws `integrations.account_expired` when not `connected`                                                   |

For Git transfers, narrow access by the vendor scopes when disclosed.
[GitHub](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps)
uses `repo` or `public_repo` for Git repository operations. The server
retains the repository visibility check.
[GitLab](https://docs.gitlab.com/user/profile/personal_access_tokens/)
accepts `read_repository` for reads and `write_repository` or `api` for
both operations. For [Bitbucket](../research/integrations/bitbucket-code.md)
use the repository read permission for fetch and both permissions for
API token pushes. The Bitbucket token form binds both token and account email.
The Git helper uses the fixed token username and never forwards the email.
An incomplete binding cannot supply a password. OAuth `repository:write` includes read. An absent list
on a native credential leaves repository permission enforcement to the
forge. Retain policy checks for agent tools and knowledge sources. An agent needs a live grant, enabled scope
and membership on the chosen account. An existing forge step cannot switch owners or accounts on Retry (R3035).

## 4. State machines

### 4.1 Account

| State                                       | Event                                                                                   | Next                                               | Who                                               |
| ------------------------------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------- |
| —                                           | connect flow completes (new/add)                                                        | `connected`                                        | local-desktop                                     |
| —                                           | sign-in done, but the vendor did not answer who the account is or list its tools (§5.8) | `error` (`unreachable`)                            | local-desktop                                     |
| `connected`                                 | refresh fails / 401 after refresh / CLI logged out                                      | `expired` (event, inbox)                           | system                                            |
| `connected`                                 | discovery or token endpoint no longer matches the entry's auth path (§6)                | `error` (`vendor_auth_changed`)                    | system                                            |
| `connected`                                 | enabling a scope whose OAuth scope is not granted                                       | `expired` (`missing_scope`)                        | system                                            |
| `connected`                                 | 403 with SSO-required, suspension, org removed                                          | `error`                                            | system                                            |
| `connected`                                 | known `expires_at` within 7 days                                                        | `connected` + reason `token_expiring` (inbox once) | system                                            |
| `connected`                                 | 3 consecutive transport failures of the vendor MCP server or API                        | `error` (`unreachable`, no inbox item)             | system                                            |
| `error` (`unreachable`)                     | a successful call or probe (§5.6)                                                       | `connected`                                        | system                                            |
| `expired` / `error`                         | reconnect flow completes with the same `external_id`                                    | `connected`                                        | local-desktop                                     |
| `expired` / `error`                         | `checkAccount` succeeds (e.g. SSO authorised in browser)                                | `connected`                                        | any allowed principal                             |
| `error` (`unreachable`) with an OAuth grant | every 10 min while it lasts (§5.6)                                                      | `connected` when the check succeeds                | system                                            |
| any                                         | disconnect                                                                              | removed (revocation §5.7)                          | local-desktop / device after desktop confirmation |

Count consecutive transport failures within one committed connection. A successful
reconnect or duplicate adoption starts a fresh count even with the same account ID.
A failed replacement leaves the existing count intact (R2282).

### 4.2 Connect flow

A superseded flow loses publication rights immediately, including while its probe is pending. Keep the final stream state for late subscribers for ten minutes. Bind regional identities to their selected endpoint (R841).

The web simulator keeps integration and account identities separate (R1070). Scripted identity probes may request a name. A replacement cancels the earlier pending probe. Confirmation challenges and submitted forms are client-bound and single-use. Host enrollment remains unavailable without a host.

| State              | Event                                                                            | Next                                                                                                                                                                                                                                                                                        |
| ------------------ | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `starting`         | method `oauth-mcp` / `oauth-pkce` / `byo-oauth`                                  | `opening-browser` → `awaiting-user`                                                                                                                                                                                                                                                         |
| `starting`         | method `device`                                                                  | `awaiting-user` (with device code)                                                                                                                                                                                                                                                          |
| `starting`         | method `token` / `secret-url` / `connection-string` / `cli` / `none`             | `probing-identity`                                                                                                                                                                                                                                                                          |
| `awaiting-user`    | callback / device grant approved                                                 | `exchanging` → `probing-identity`                                                                                                                                                                                                                                                           |
| `awaiting-user`    | denied / expired (device code lifetime, or 10 min) / cancel                      | `failed` `mcp.oauth_denied` / `failed` `mcp.oauth_timed_out` / `cancelled`                                                                                                                                                                                                                  |
| `probing-identity` | identity ok, new `external_id` (new/add)                                         | `completed`                                                                                                                                                                                                                                                                                 |
| `probing-identity` | identity ok, `external_id` already connected (new/add)                           | `completed` with the existing `accountId`: the new credential is adopted by that account as a reconnect would (old credential replaced and discarded, not revoked); nothing is revoked; the success step says the account was already connected (`integrations.account_exists` as a notice) |
| `probing-identity` | reconnect, `external_id` differs                                                 | `failed` `integrations.account_mismatch` (token discarded)                                                                                                                                                                                                                                  |
| `probing-identity` | identity `ask`                                                                   | `needs-name` → `completed` after `nameAccount`                                                                                                                                                                                                                                              |
| `needs-name`       | nobody types a name for 9 min after the sign-in                                  | `completed` with the name that the account has, else the name of the integration                                                                                                                                                                                                            |
| `probing-identity` | after a browser or device sign-in, any failure other than a refusal of the grant | `completed` with the notice `integrations.connected_unchecked`; the account is `error` (`unreachable`) until a check completes it (§5.8). A reconnect of a working account ends `failed` instead and changes nothing                                                                        |
| `probing-identity` | the vendor refuses the grant or the credential, or any failure of another method | `failed` with the mapped error                                                                                                                                                                                                                                                              |

When MCP discovery requires a BYO client, `needs-client` supplies the nested
`authFlowId` for L15's `mcp.provideAuthClient` before opening the browser. The parent
owns that flow and cancels it on replacement, cancellation or timeout. A duplicate's
`completed` carries the `integrations.account_exists` notice. A late callback cannot
publish an account or overwrite the result of another flow (R558, R560).

Only one flow per integration at a time; a second `startConnect` cancels the first (its stream ends
`cancelled`). Nothing is revoked on a duplicate because some vendors revoke every grant of a client
for a user when any one of its tokens is revoked (§11 Spikes). For
`remote-mcp` and `local-mcp` entries, `probing-identity` also performs L15's tool preview (one start
and `tools/list`); that first list, filtered by the enabled scopes, is approved as part of the
connect and is shown on the success step (L15 §4.1 bootstrap).
On reconnect or duplicate adoption the success view reflects the final
review states of the surviving account. Validate both previews before
publication. Refresh the signed tool index after account adoption, removal
or default selection. A check opens a disposable peer with the stored
method, destination and account context. A different verified identity
cannot renew the connection (R770).

## 5. Rules and limits

A staged MCP peer sees only the credential for the chosen catalogue
method. A failed or cancelled candidate cannot replace the existing peer.
Account removal invalidates the live peer and drops the package lock.
A duplicate identity adopts the surviving account ID (R756).
Once the transaction commits, report completion exactly once. Late cancellation, registration cleanup and reindex failures cannot change that outcome (R2171).

An MCP OAuth draft accepts only a catalogue integration and an optional
existing account of that integration. Resolve the method, region, scopes,
owner and resource through the same preparation as the connect dialog.
A draft authorizes a staged grant only. Account publication still requires
a successful identity and tool check in the connect flow (R772).

R759. Only a new server may bootstrap tool approvals. Keep a pending
record for uncovered and disabled tools in its drawer. Reconnect and
duplicate account adoption reuse the existing server's review history,
even after an empty list. Recheck scope eligibility and risk at adoption
and publish the final tool states with the account. Apply the catalogue's
tool prefix filter to both preview and later refreshes.

### 5.1 Connect method selection

`connectMethods` returns the entry's `auth` list in order, each marked `available`:
`cli` is available only when the binary exists and `gh auth token --hostname <h>` /
`glab config get token --host <h>` exits 0. Look for the binary in the absolute entries of
`PATH` (R1421) and then in the folders where the installers of the system put it: an app
opened from the Finder has a `PATH` of four system folders, so a `gh` of Homebrew was never
found (R5820). The `device` method requires a registered
client ID. When GitHub or GitLab has no project registration, offer the public
application ID as a required field (R3247). A blank or missing ID cannot start
the grant. A self-managed site always requires the user's own application.
`byo-oauth`
is always available and shows its steps (§5.1.1). A missing project registration makes only the
dependent option unavailable. Retain the rest of that entry's ordered methods and guides.

**What the dialog shows (R5820).** The dialog lists only the methods that are available, in this
order: those that ask for no value, those that ask for a credential, and those that need an app of
the person's own (`last`). Within each, the order of the catalogue holds. It selects the method that
the account has, else the one with `preferred`, else the first. One method shows no choice. A method
that is not available has no row and no text, except in two cases: no method is left, or the account
signed in with that one. Then its reason stands above the form, with what is missing by name:
`integrations.registration_missing` (`name`) or `integrations.cli_missing` (`tool`). The order is one
of the view. A method keeps its index in the catalogue, which the account row stores. A missing
required parameter never becomes a placeholder on the wire (R553, R559).

**No warning before an attempt (R5941, ADR 0218).** `verification: 'unverified'` states that no
maintainer has confirmed the entry with a real account. A person can do nothing with that before an
attempt, so the dialog says it only after an attempt failed, next to a link that reports the problem.
`verification: 'failed'` keeps its warning before the attempt (§5.2).

**Reviewed selection (R2240).** A reviewed release may set `verifiedMethod` only on a
verified entry and within its own ordered list. Expose `preferred: true` on that method
only when available. Select the
preferred usable option first unless the user already chose one. Keep separate radio
choices and clear private inputs on every variant change, including the two Datadog token
variants. Resolve each submitted variant against the exact
secure field names before dispatch. A selection does not change an existing account.

**Bundled policy (R690).** Validate the ordered methods, release targets, evidence references,
native risk floors, grant coverage and region keys when constructing the catalogue. Use the
same validated snapshot for method selection and for projecting all summaries. M5 exposes the
MCP side of Bitbucket alongside the shared Atlassian service. Its native methods, like the
Intercom and Vercel native alternatives, require M6. CLI detection reports only success and
runs on an explicit local request. Keep project and user registrations distinct. PagerDuty's
CIMD path requires the configured client. Preserve the manual token option.
The setup records in [guides](../../research/integrations/guides/) describe unverified
paths, with links to the observed evidence and the provider's instructions.

**Local login tools (R1421).** Resolve the selected executable on absolute PATH
entries. Use a supervised, shell-free invocation with the base environment and
closed stdin. A new login probe targets the public forge. Reconnection looks
up the selected account's exact host, including a non-default port. Reject
noncanonical authorities and cross-forge public hosts. Discard stderr and
accept only one nonempty printable ASCII credential, at most 16 KiB, within
five seconds. Drop it after use. Cancellation and Core shutdown terminate
outstanding helpers. Test boots disable discovery of user login tools.

**URLs handed to the OS browser.** A device-flow `verification_uri` (and `verification_uri_complete`),
an `oauth-pkce`/`byo-oauth`/`authorize-token` authorization URL, and every action link the drawer
opens from vendor data (SSO URL of §5.6, revoke links) must pass the external-URL allow-list owned
by L03 §5.12, `isOpenableExternalUrl(url, 'server')` (`https:`; `http:` only on a loopback host; no
userinfo), before the Core puts it in a view or passes it to `os.openExternal { url, source:
'server' }`; one that fails ends the flow `failed` with `net.blocked_scheme`
(device flow) or is shown as plain text without a link. Main applies the same list again (L01 §3.6).
Catalogue issuers and endpoints are fixed by the catalogue, so the confirmation of a private or
non-standard-port authorization-server origin (L03 §5.11 "Confirmed authorization-server origins",
L15 §5.8 `oauth_allowed_origins_json`) is never offered for an integration; a base URL the user
enters for a self-hosted vendor (GHES, self-managed GitLab) is user configuration in L03 §5.11's
sense, as a user-added server origin is for L15.

#### 5.1.1 Setting it up at the service (R5821)

Nobody should have to read a manual to connect an app. What Koda knows about the page where a
credential is made, it uses.

- **Steps.** `setup` of a method lists what the person does at the service: a short text, the page
  itself, and the values that the page asks for and Koda knows (redirect addresses, scopes). Where a service
  takes values in the address, the page opens filled in: the permissions of a GitHub token, the
  scopes of a GitLab token, the manifest of the Slack app. `{field}` in an address stands for what
  the person typed in that field. An empty field gets the focus and nothing opens. The steps are in
  `src/contracts/integration-setup.ts`, their sources in
  `docs/research/integrations/setup-pages.md`. The guide stays as a second link.
- **What was copied.** A field can have a `shape`, a pattern of how the service writes it. Pressing
  the button of a page calls `takeCopied` with `begin: true`, and the Core remembers a digest of what
  the clipboard holds then. Each time the window gets the focus again the dialog calls `takeCopied`,
  and the Core asks main for the clipboard (`os.clipboardMatch`, L01 §3). Main answers only a text
  that matches a shape of this method as a whole. The Core takes only a new one. A value that is no
  secret fills its field. A secret goes from the Core into a submitted Secure Form and only the id of
  that form is answered, so neither the renderer nor an RPC result ever has it. A watch belongs to
  one client, one app and one method, lasts 30 minutes and ends with the client. The dialog says that
  Koda takes the value before the person leaves. Without a desktop (a headless Core, the web
  preview, the phone) nothing is taken and the person pastes. A method with two secrets is filled in
  by hand, because a Secure Form is answered once.
- **No second press.** When no required field is open any more, the dialog connects: after the last
  value was taken, and after a paste whose text has the shape of its field. Typing never submits. A
  shape is never a validation error: a service can change how it writes a token.
- **One press.** Pressing an app, "Reconnect" or "Add account" begins the sign-in at once when the
  selected method is `oauth-mcp` or `oauth-pkce`, asks for no value and leaves no region to choose:
  the page of the service asks for the consent. "Connect another way" ends that flow and shows the
  form, and so does a flow that fails. A `cli` sign-in has no page that asks, so it waits for the
  button. A link into Koda (`?integration=`) never begins a sign-in.
- **Device code.** The button that opens the page copies the code as well.
- **Google asks for the secret (R5822).** The token endpoint refuses a desktop client without its
  `client_secret`, also with PKCE, so the `byo-oauth` methods of Google are `confidential`.
- **Microsoft's redirect (R5822).** The registration page refuses `http://127.0.0.1` and the service
  ignores the port of `http://localhost` only. `redirectHost: 'localhost'` on a method changes the
  name in the address. Koda still listens on 127.0.0.1 alone.
- **Microsoft's sign-in.** The token request and the authorization request carry no `resource`: the
  service takes it from the scopes and refuses the parameter (`AADSTS901002`). A Graph token is
  opaque to Koda even when it is a JWT, so L15 §5.8 checks no audience or issuer in it. A granted
  permission counts with or without `https://graph.microsoft.com/` in front. `offline_access` is asked
  for and never listed as granted, so no scope requires it. `prompt=select_account` lets a person add
  a second account. The profile (`/me`, `User.Read`) names the account, also without a OneDrive.
- **Personal and company accounts of Microsoft.** Microsoft Search refuses a personal account, so
  `search` reads `driveType` first and searches the person's own OneDrive there. Teams and SharePoint
  need a work or school account, so `teams.read` starts off and `sites.read` is a scope of its own.
  Channel messages are left out: to read them, a tenant needs its administrator.

### 5.2 Catalogue: auth path per integration

The sign-in probe and every fresh account lease derive the same endpoint,
method, regional choice and launch arguments from the current catalogue.
Validate a secret URL against its origin before it enters the transport.
Only the approved header names or connection-string environment variable
appear in the launch review. No value or secret URL is copied into the
server record. Supabase's read-only query parameter reflects the active
write scope at authorization and launch. A changed resource requires a
new authorization before dispatch (R761).

Legend — **Kind**: N native connector (§5.12), R remote MCP, L local MCP, B bridge, `link` a card
without accounts; R/N: the vendor's MCP where it serves the account, else the native connector. **Gate** `m5-verify`: the vendor
behaviour below is not yet verified. Verification has three parts:

1. **M0 spike.** Before any connector or catalogue UI is built, each `m5-verify` entry is checked
   against the live endpoint and the evidence is committed as
   `docs/research/integrations/<id>.md`: date, PRM and AS metadata dumps (or the probe response),
   the auth path actually observed, and for L13 sources the search and fetch tools L13 §5.1 relies
   on. The entry's `evidence` points at it. An entry whose observed path differs from this table is
   corrected here before enabling the affected method: its path moves to the next one in the order of preference
   below that the spike did observe. Removing an entry is not an outcome of the spike (R64).
2. **Scheduled job.** The catalogue verification test (§10 #14) runs weekly in CI (L29) and before
   every release; a failure opens an issue. At release time a still-failing entry ships with its
   default switched to the next verified path of its row (for most rows the BYO app or the personal
   token, which do not depend on vendor discovery); if no path of the row verifies, it ships
   **listed** with `verification: 'failed'`, and the connect dialog warns before the user may
   continue ("Verification failed. Review this service before connecting."). Nothing is hidden.
3. **Runtime.** After release a vendor can change its auth without a Koda release; that case is the
   `vendor_auth_changed` failure (§6).

**Order of preference (R64).** Each row's auth path lists, default first, the methods that exist
for that vendor in this order: (1) vendor remote MCP with DCR or CIMD (`oauth-mcp`); (2) a
public-client PKCE app the maintainers register (`oauth-pkce`, §5.3.1); (3) device flow
(`device`); (4) the user's own OAuth app (`byo-oauth`, guided, §5.2.1); (5) a
personal token, key or connection string (`token`, `connection-string`). Where a vendor offers
only (4) and (5), that is the path; the entry is still listed. A vendor that offers a remote MCP but
no DCR/CIMD gets (4)/(5) against that MCP server; one with no usable MCP server gets a native
connector (§5.12) with the same order.

**Delivery.** M5 closes with GitHub and GitLab (native), Linear, Notion, Sentry (`oauth-mcp`) and
Hugging Face (`token`) verified by the spike and the job. Every other row has a `delivery`
milestone (M5 for the remote-MCP and token rows, M6 for the native connectors that need code,
M7 for the chat bridges); a row whose milestone has not arrived is listed with the dialog's
"Coming in a later update" state and the "Add MCP server" alternative, never absent. In M7 a set of
ready entries stands beside the milestone. Each bridge and the Webhooks entry join it when their own
code is connected, and the mock uses the same set (R4132). All four are in it (R5604), so no row says
"Coming in a later update" any more; the state stays for a row that comes before its code.

Apply delivery per path (R559). M5 owns local and remote MCP, including token-backed
MCP, and the two native forge accounts above. Intercom's US MCP path and Vercel's
MCP path belong to M5 subject to the vendor gates. Their native alternatives
(Intercom EU/AU and Vercel token) require M6 code, as do the other native connectors
in §5.12 apart from GitHub and GitLab. A token by itself cannot execute a native
connector. M7 owns bridge delivery and the Webhooks destination.

Build native tool definitions only for connected, delivered native
integrations. Derive input schemas from the executable handlers and classes
from the catalogue. Bind review to their canonical names and schemas.
The M5 inventory consists of 13 GitHub and 11 GitLab API tools.
The GitLab `push_branch` action uses Git execution in L20 at M6. The project, account
and host policy are resolved from the running session. Readable native files go through
its attachment owner. For Vercel `set_env`, allow the secure form its full 30 minutes,
then the existing request budget. Neither the form nor a Git target can be transferred
between calls. Capture approval and membership before resolving credentials and recheck
both after the await (R3256).
Remove credentials and account labels from this shared index. The agent
selector is added at read time after eligibility checks (R776).
M5 still lists those
entries, validates their methods and collects their evidence. Verify the six required
paths with public discovery or probes and the catalogue job. Record authenticated
smoke separately when the account owner can run it. A mock or an unverified fallback
does not meet the six-path gate.

| Integration                                      | Kind | Endpoint / API                                                                                                                                                                                                                                                                                           | Auth path (default first)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Client registration                                                                                                                                                                                                                                | Expiry and refresh                                                                                                                                                                                                                                                                  | Revocation on disconnect                                                                                                                                                                                                | Gate         |
| ------------------------------------------------ | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| GitHub                                           | N    | `api.github.com` (GHES: `base_url/api/v3`) via Octokit for native tools and guarded REST/GraphQL for Code (L20, ADR 0146)                                                                                                                                                                                | 1. reuse `gh` login (token read on demand, never copied); 2. **device flow** with Koda's OAuth App (scopes `repo read:org workflow user:email`); 3. fine-grained PAT. GHES: device flow with a BYO OAuth App client id, or PAT                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Use an explicitly supplied public client ID with device flow enabled, or the project registration when configured                                                                                                                                  | Respect the token expiration header when present. Organization policy or inactivity can invalidate access.                                                                                                                                                                          | revoking an OAuth App token needs the client secret, which Koda does not have: Koda deletes it locally and opens `github.com/settings/connections/applications/<client_id>`; PAT: opens token settings; `gh`: untouched | —            |
| GitLab                                           | N    | `gitlab.com/api/v4` or `base_url` via `@gitbeaker/rest`                                                                                                                                                                                                                                                  | 1. reuse `glab` login; 2. **device authorization grant** with Koda's GitLab.com application (scopes `api read_user`); 3. PAT. Self-managed: device grant with a BYO application id, or PAT                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Use a configured non-confidential application or a supplied application ID. Use scopes compatible with its grant type.                                                                                                                             | Use the returned expiry and refresh when supported.                                                                                                                                                                                                                                 | Attempt the advertised revocation endpoint. Offer manual revocation when public-client revocation fails. Leave CLI credentials untouched.                                                                               | —            |
| Linear                                           | R    | `https://mcp.linear.app/mcp`                                                                                                                                                                                                                                                                             | `oauth-mcp`, then personal API key where supported                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | CIMD when configured, then DCR                                                                                                                                                                                                                     | per AS; refresh via L15                                                                                                                                                                                                                                                             | RFC 7009 if advertised                                                                                                                                                                                                  | m5-verify    |
| Jira                                             | R    | `https://mcp.atlassian.com/v2/mcp?tools=all`, paginated, filtered to Jira                                                                                                                                                                                                                                | `oauth-mcp`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | CIMD or DCR shared with the other Atlassian products on this origin                                                                                                                                                                                | per AS                                                                                                                                                                                                                                                                              | RFC 7009 if advertised                                                                                                                                                                                                  | m5-verify    |
| Confluence                                       | R    | same server as Jira, tools filtered to Confluence                                                                                                                                                                                                                                                        | `oauth-mcp`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Shared client, separate account grant and tool filter                                                                                                                                                                                              | per AS                                                                                                                                                                                                                                                                              | RFC 7009                                                                                                                                                                                                                | m5-verify    |
| Slack                                            | R    | `https://mcp.slack.com/mcp`                                                                                                                                                                                                                                                                              | 1. **BYO Slack app** (`byo-oauth`): the user creates the app from the manifest that Koda shows (user scopes including the `channels:history`/`groups:history` read scopes events need, MCP enabled, token rotation off, PKCE on, the redirects with `localhost`), copies its client ID and signs in through the browser. With PKCE on, Slack treats `http://localhost` as the redirect of a desktop app and asks for no secret; 2. `token`: the `xoxp-` user token of that app in the Secure Form, sent as `Authorization: Bearer`. When the user has a reachable address (L18 §5.7.2) the manifest also gets `event_subscriptions` with the subscription URL and the bot events of L18 §5.7.1 | the user's own internal app (Slack admits MCP clients that are internal or Marketplace apps)                                                                                                                                                       | user tokens without rotation do not expire; 401 → `expired`                                                                                                                                                                                                                         | `auth.revoke` with the token                                                                                                                                                                                            | m5-verify    |
| Notion                                           | R    | `https://mcp.notion.com/mcp`                                                                                                                                                                                                                                                                             | `oauth-mcp`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | CIMD or DCR                                                                                                                                                                                                                                        | Honor returned expiry. Rotate the refresh token atomically and stop on invalid_grant.                                                                                                                                                                                               | RFC 7009 if advertised                                                                                                                                                                                                  | m5-verify    |
| Figma                                            | L    | `http://127.0.0.1:3845/mcp`, served by the Figma desktop app's Dev Mode MCP server                                                                                                                                                                                                                       | `none` (loopback, the user enables it in Figma); one account "This computer"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | none                                                                                                                                                                                                                                               | n/a; unreachable → row `error` "Open Figma desktop"                                                                                                                                                                                                                                 | none needed                                                                                                                                                                                                             | m5-verify    |
| Sentry                                           | R    | `https://mcp.sentry.dev/mcp`                                                                                                                                                                                                                                                                             | `oauth-mcp` or Sentry API token via the documented Sentry-Bearer scheme                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | CIMD or DCR                                                                                                                                                                                                                                        | per AS                                                                                                                                                                                                                                                                              | RFC 7009 if advertised                                                                                                                                                                                                  | m5-verify    |
| Stripe                                           | R    | `https://mcp.stripe.com`                                                                                                                                                                                                                                                                                 | `oauth-mcp` or agent API key with minimal permissions as Bearer. Warn about ordinary restricted keys before 2027-01-11.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | DCR or key                                                                                                                                                                                                                                         | Use the issuer lifetime. A failed key needs replacement.                                                                                                                                                                                                                            | Revoke the grant when supported or open Dashboard → API keys                                                                                                                                                            | m5-verify    |
| Telegram                                         | B    | Bot API `api.telegram.org`, long polling `getUpdates` (no public webhook); the Bot API has no history read, so group context comes from the bridge's own short buffer (§5.12), and a bot sees other members' group messages only with its privacy mode off (BotFather `/setprivacy`; the drawer says so) | `token`: bot token from @BotFather; plus pairing: only Telegram user ids the user pairs with a one-time code may talk to agents (L18/L19)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | none                                                                                                                                                                                                                                               | no expiry; 401 → `expired`                                                                                                                                                                                                                                                          | token deleted; guide says `/revoke` in BotFather                                                                                                                                                                        | — (ships M7) |
| Supabase                                         | R    | `https://mcp.supabase.com/mcp?read_only=true` (`read_only=false` only while the write scope is enabled)                                                                                                                                                                                                  | `oauth-mcp`, then a scoped personal token                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | DCR. The issuer gives a secret with the registration, which stays in the vault (L15 §5.8).                                                                                                                                                         | per AS                                                                                                                                                                                                                                                                              | RFC 7009 if advertised                                                                                                                                                                                                  | m5-verify    |
| Cloudflare                                       | R    | `https://mcp.cloudflare.com/mcp` plus the existing specialist servers `https://bindings.mcp.cloudflare.com/mcp`, `https://observability.mcp.cloudflare.com/mcp`, `https://dns-analytics.mcp.cloudflare.com/mcp`                                                                                          | `oauth-mcp` or `token`: a scoped Cloudflare API token as Bearer to these three Cloudflare-owned servers (one credential, three connections). Never copy permissions to a broader execution tool.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Check each resource separately. Keep independent grants for distinct origins.                                                                                                                                                                      | token expiry if the user set one; 401 → `expired`                                                                                                                                                                                                                                   | opens dashboard token page                                                                                                                                                                                              | m5-verify    |
| Datadog                                          | R    | `https://mcp.<site>/v1/mcp` for US1, US3, US5, EU1, UK1, AP1 and AP2. Select an enumerated site.                                                                                                                                                                                                         | `oauth-mcp`, then scoped PAT or service-account token as Bearer. Retain existing `dd-api-key` and `dd-application-key` pairs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | DCR at all seven sites. Each site is its own issuer.                                                                                                                                                                                               | PATs expire. Track the lifetime of other methods as supplied.                                                                                                                                                                                                                       | opens key pages                                                                                                                                                                                                         | m5-verify    |
| Hugging Face                                     | R    | `https://huggingface.co/mcp`                                                                                                                                                                                                                                                                             | 1. `oauth-mcp` with `openid profile read-mcp read-repos`, and `inference-api` only with the write scope; 2. `token`: fine-grained access token as Bearer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | DCR. The issuer gives a secret with the registration.                                                                                                                                                                                              | OAuth: per AS. Token: respect user expiry and inactivity revocation. A rejected credential needs replacement.                                                                                                                                                                       | OAuth: `/oauth/revoke`; token: opens token settings                                                                                                                                                                     | m5-verify    |
| Docker                                           | L    | `docker mcp gateway run` (Docker Desktop MCP Toolkit), launch kind `binary` with the resolved `docker` path                                                                                                                                                                                              | `none`; one account "This computer"; Docker Desktop holds the per-tool secrets                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | none                                                                                                                                                                                                                                               | n/a; gateway missing → `mcp.runtime_missing`                                                                                                                                                                                                                                        | none                                                                                                                                                                                                                    | m5-verify    |
| Asana                                            | R    | `https://mcp.asana.com/v2/mcp`                                                                                                                                                                                                                                                                           | `byo-oauth`: the user creates an “MCP app” in the Asana developer console with the three redirects, allows their workspace and copies client ID and secret (kept in the vault); PKCE S256                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | the user's own app                                                                                                                                                                                                                                 | per AS; refresh                                                                                                                                                                                                                                                                     | RFC 7009 if advertised                                                                                                                                                                                                  | m5-verify    |
| ClickUp                                          | R    | `https://mcp.clickup.com/mcp`                                                                                                                                                                                                                                                                            | `oauth-mcp`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | CIMD or DCR                                                                                                                                                                                                                                        | per AS                                                                                                                                                                                                                                                                              | RFC 7009 if advertised                                                                                                                                                                                                  | m5-verify    |
| Airtable                                         | R    | `https://mcp.airtable.com/mcp`                                                                                                                                                                                                                                                                           | `oauth-mcp`, then `token`: personal access token (scoped to chosen bases) as Bearer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | DCR. The vendor says that it can refuse a CIMD client                                                                                                                                                                                              | Use the issuer lifetime for OAuth, check the token on 401.                                                                                                                                                                                                                          | opens token page                                                                                                                                                                                                        | m5-verify    |
| Intercom                                         | R/N  | US and EU workspaces: `https://mcp.intercom.com/mcp` and `https://mcp.eu.intercom.com/mcp`; any workspace, and the only path in AU: native connector `intercom-rest` on the regional REST API (`api.intercom.io`, `api.eu.intercom.io`, `api.au.intercom.io`), chosen by `region` at connect             | US and EU: `oauth-mcp`; every region: the access token of the user's own app (`token`). An own OAuth app is no path, because Intercom accepts only `https:` redirects                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | DCR                                                                                                                                                                                                                                                | per AS                                                                                                                                                                                                                                                                              | RFC 7009 if advertised                                                                                                                                                                                                  | m5-verify    |
| PagerDuty                                        | R    | `https://mcp.pagerduty.com/mcp` or `https://mcp.eu.pagerduty.com/mcp` according to site                                                                                                                                                                                                                  | 1. `oauth-mcp` once Koda has a published client (`registration: 'cimd'`); 2. `byo-oauth`: an app with Scoped OAuth that a manager, an admin or the owner of the account creates, with client ID and secret; 3. `token`: user API token, header `Authorization: Token token=<key>`                                                                                                                                                                                                                                                                                                                                                                                                              | CIMD with administrator approval where available, or the user's own app                                                                                                                                                                            | OAuth: per AS. Token: no expiry; 401 → `expired`                                                                                                                                                                                                                                    | OAuth: `/global/oauth/revoke`; token: opens user settings                                                                                                                                                               | m5-verify    |
| MongoDB                                          | L    | npm `mongodb-mcp-server` (MongoDB, Inc.), exact version + integrity, `--readOnly` unless the write scope is on (consent hash includes it)                                                                                                                                                                | `connection-string` into the vault, passed as the server's documented env key                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | none                                                                                                                                                                                                                                               | n/a; auth errors in tool results → `error`                                                                                                                                                                                                                                          | none (string deleted)                                                                                                                                                                                                   | m5-verify    |
| Redis                                            | L    | PyPI `redis-mcp-server` (Redis, Inc.) via `uvx`, exact version                                                                                                                                                                                                                                           | `connection-string` (`redis://` / `rediss://` URL) as the server's documented env key                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | none                                                                                                                                                                                                                                               | n/a                                                                                                                                                                                                                                                                                 | none                                                                                                                                                                                                                    | m5-verify    |
| HubSpot                                          | R    | `https://mcp.hubspot.com`                                                                                                                                                                                                                                                                                | `byo-oauth`: the user creates the MCP connector HubSpot requires in their account, with the redirects on `localhost` (the only host HubSpot takes without TLS); PKCE, client ID and secret                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | the user's own app                                                                                                                                                                                                                                 | refresh via AS                                                                                                                                                                                                                                                                      | RFC 7009 if advertised                                                                                                                                                                                                  | m5-verify    |
| Zapier                                           | R    | `https://mcp.zapier.com/api/v1/connect` or the user's personal Zapier MCP server URL                                                                                                                                                                                                                     | `oauth-mcp` or `secret-url`: the URL embeds a credential, so it is stored in the vault and shown masked                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | DCR for the public endpoint                                                                                                                                                                                                                        | Per issuer for OAuth. Reject expired personal URLs.                                                                                                                                                                                                                                 | opens mcp.zapier.com to rotate                                                                                                                                                                                          | m5-verify    |
| Vercel                                           | R/N  | `https://mcp.vercel.com` or native connector `vercel` on `api.vercel.com`                                                                                                                                                                                                                                | 1. `oauth-mcp` once Koda has a published client (`registration: 'cimd'`); 2. team-scoped access token for the native connector                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | CIMD (§5.3) without client prereview, or a client that Vercel reviewed. The metadata lists a registration endpoint, and the documentation limits it to reviewed clients.                                                                           | MCP: per AS; token: the expiry the user chose, read at probe                                                                                                                                                                                                                        | MCP: RFC 7009 if advertised; token: opens the dashboard tokens page                                                                                                                                                     | m5-verify    |
| Gmail                                            | N    | native connector `google` on `gmail.googleapis.com`; a Google-hosted Workspace MCP server replaces it as path 1 if the spike finds one with DCR/CIMD                                                                                                                                                     | 1. `oauth-mcp` if found; 2. `oauth-pkce` with **Koda's Google client** (installed-app client, loopback redirect, `access_type=offline`) once Google has verified it for the scopes listed in the evidence record; 3. `byo-oauth`: the user's own Google Cloud project and "Desktop app" client, guided step by step (consent screen, scopes, publishing status); for Gmail push events the guide adds creating a Pub/Sub topic, granting `gmail-api-push@system.gserviceaccount.com` publish rights and a push subscription to the reachable address (L18 §5.7.2), else events use polling                                                                                                     | Koda maintainers register one Google client and apply for verification; restricted Gmail scopes additionally need Google's yearly security assessment for a client Koda ships, which is Google's term — until it passes, Gmail's default is path 3 | access token 1 h, refreshed with the stored refresh token; a BYO client left in "Testing" status gets refresh tokens Google expires after 7 days: the guide states it and how to set the project to "In production" (the user's own app, used by the user), which removes the limit | `oauth2.googleapis.com/revoke` with the refresh token                                                                                                                                                                   | m5-verify    |
| Google Calendar                                  | N    | native connector `google` on `www.googleapis.com/calendar/v3`; same MCP rule as Gmail                                                                                                                                                                                                                    | same order as Gmail; Calendar scopes are "sensitive", not restricted, so path 2 needs Google's verification only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | same Google client; one BYO client serves all Google entries                                                                                                                                                                                       | as Gmail                                                                                                                                                                                                                                                                            | as Gmail                                                                                                                                                                                                                | m5-verify    |
| Google Drive                                     | N    | native connector `google` on `www.googleapis.com/drive/v3`; same MCP rule as Gmail                                                                                                                                                                                                                       | same order; path 2 requests `drive.file` (files the user opens with Koda's picker) and, for full-Drive search, `drive.readonly`, which is restricted (same Google term as Gmail: BYO until assessed)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | same Google client                                                                                                                                                                                                                                 | as Gmail                                                                                                                                                                                                                                                                            | as Gmail                                                                                                                                                                                                                | m5-verify    |
| YouTube                                          | N    | native connector `google` on `www.googleapis.com/youtube/v3`                                                                                                                                                                                                                                             | 1. Koda's or the user's Google client (as Gmail) with `youtube.readonly` (and `youtube.force-ssl` only while the captions scope is on); 2. API **key** (`token`) for public data only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | same Google client                                                                                                                                                                                                                                 | as Gmail; key: no expiry                                                                                                                                                                                                                                                            | as Gmail; key: opens the Cloud console credentials page                                                                                                                                                                 | m5-verify    |
| Magnific                                         | R    | `https://mcp.magnific.com`                                                                                                                                                                                                                                                                               | `oauth-mcp` (DCR, CIMD). Generating has the class `spend`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Higgsfield                                       | R    | `https://mcp.higgsfield.ai/mcp`                                                                                                                                                                                                                                                                          | `oauth-mcp` (registration, CIMD). The names of its tools are not documented.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| vidIQ                                            | R    | `https://mcp.vidiq.com/mcp`                                                                                                                                                                                                                                                                              | `oauth-mcp` (DCR, CIMD). No revocation endpoint.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Blender                                          | L    | PyPI `mcp-for-blender` (community project, GPL-3.0) via `uvx`, exact version and hash, with the fixed `settings` of the entry                                                                                                                                                                            | `none`; one account "This computer"; the add-on in Blender listens on loopback                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Discord                                          | B    | native connector `discord`: REST `discord.com/api/v10` and the Gateway WebSocket (no public endpoint needed)                                                                                                                                                                                             | **bot token** (`token`): the user creates an application and bot in the Discord developer portal; the guide lists the intents (Message Content is a privileged intent the user turns on for their own bot) and generates the install URL with the exact permissions                                                                                                                                                                                                                                                                                                                                                                                                                            | the user's own application                                                                                                                                                                                                                         | bot tokens do not expire; 401 → `expired`                                                                                                                                                                                                                                           | token deleted; guide says "Reset Token" in the portal                                                                                                                                                                   | m5-verify    |
| WhatsApp                                         | B    | native connector `whatsapp` on the WhatsApp Business Cloud API (`graph.facebook.com`)                                                                                                                                                                                                                    | **system-user access token** (`token`) of the user's own Meta app and WhatsApp Business account, plus the phone number id and the app secret (for webhook signatures), all in the Secure Form                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | the user's own Meta app                                                                                                                                                                                                                            | system-user tokens chosen "never expire" do not; others per their expiry, read at probe                                                                                                                                                                                             | token deleted; guide opens Business settings → System users                                                                                                                                                             | m5-verify    |
| Postgres                                         | N    | native connector `postgres` (wire protocol from the Core, TLS)                                                                                                                                                                                                                                           | `connection-string` into the vault; TLS `verify-full` by default, `require`/`disable` only as a per-account opt-in naming the risk (`integrations.postgres_tls_risk`); loopback hosts default to `disable`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | none                                                                                                                                                                                                                                               | no expiry; auth failure → `expired`                                                                                                                                                                                                                                                 | secret deleted                                                                                                                                                                                                          | —            |
| Bitbucket                                        | R/N  | Atlassian v2 with a Bitbucket-only tool filter and native forge access at `api.bitbucket.org/2.0` (L20)                                                                                                                                                                                                  | `oauth-mcp` at the shared origin, then BYO Bitbucket OAuth with the first fixed callback, then API token using Basic with the account email                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | the user's own consumer                                                                                                                                                                                                                            | OAuth access token per AS, refreshed; API token: the expiry the user chose, read at probe                                                                                                                                                                                           | OAuth: token deleted, consumer page link; API token: opens Atlassian account security                                                                                                                                   | m5-verify    |
| Trello                                           | R/N  | `https://mcp.trello.com/v1`, or native connector `trello` on `api.trello.com/1`                                                                                                                                                                                                                          | 1. `oauth-mcp` with the Atlassian issuer, on any Trello plan; 2. the user's own key and token (`authorize-token` with `keyOwner: 'byo'`): the console of Trello creates the key and links to the page that shows the token, and both go into the Secure Form                                                                                                                                                                                                                                                                                                                                                                                                                                   | DCR at the Atlassian issuer                                                                                                                                                                                                                        | OAuth: per AS. Token: as chosen at authorisation                                                                                                                                                                                                                                    | OAuth: RFC 7009 if advertised; token: `DELETE /1/tokens/<token>`                                                                                                                                                        | m5-verify    |
| Dropbox                                          | N    | native connector `dropbox` on `api.dropboxapi.com` / `content.dropboxapi.com`; a Dropbox-hosted MCP with DCR/CIMD becomes path 1 if found                                                                                                                                                                | 1. `oauth-mcp` if found; 2. `oauth-pkce` with **Koda's Dropbox app** (public client, no secret, `token_access_type=offline`); 3. `byo-oauth` with the user's own app                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Koda maintainers register the app and apply for production status (a development-status app has a user cap set by Dropbox)                                                                                                                         | access token ~4 h, refreshed                                                                                                                                                                                                                                                        | `POST /2/auth/token/revoke`                                                                                                                                                                                             | m5-verify    |
| Microsoft (Outlook, Teams, OneDrive, SharePoint) | N    | native connector `microsoft` on Microsoft Graph (`graph.microsoft.com/v1.0`); a Microsoft-hosted MCP with DCR/CIMD becomes path 1 if the spike finds one                                                                                                                                                 | 1. `oauth-mcp` if found; 2. `oauth-pkce` with **Koda's multi-tenant Entra app** once registered and publisher-verified; 3. `byo-oauth`: the user's own Entra app registration (public client, loopback redirects `KODA_OAUTH_REDIRECTS`, delegated `User.Read` and `offline_access`, plus the permissions of the scopes that are on: none needs an administrator by itself), guided step by step; the guide states that a work tenant may require administrator consent and links the consent request page. Until path 2 exists, `knowledge.sources` reports `needs: 'byo-app'` (L13)                                                                                                          | Koda maintainers register the app; a tenant administrator can block user consent, which is the tenant's policy                                                                                                                                     | access token ~1 h, refreshed                                                                                                                                                                                                                                                        | token deleted; guide links the app's "My Apps" removal page                                                                                                                                                             | m5-verify    |
| Zoom                                             | N    | native connector `zoom` on `api.zoom.us/v2`; a Zoom-hosted MCP with DCR/CIMD becomes path 1 if found                                                                                                                                                                                                     | Public PKCE where configured. Keep the user's own general app with PKCE and the account-level Server-to-Server client-credentials option.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | the user's own app                                                                                                                                                                                                                                 | access token 1 h; user app: refresh token; S2S: minted again from the stored credentials                                                                                                                                                                                            | user app: `POST /oauth/revoke`; S2S: credentials deleted, guide links the app page                                                                                                                                      | m5-verify    |
| Shopify                                          | N    | native connector `shopify` on the store's Admin GraphQL API (`<store>.myshopify.com/admin/api/<pinned version>/graphql.json`)                                                                                                                                                                            | Support same-organization client credentials where eligible. Retain **Admin API access token** of a custom app the store owner creates for their store (`token`, header `X-Shopify-Access-Token`), plus its API secret for webhook signatures; the guide lists the access scopes per catalogue scope                                                                                                                                                                                                                                                                                                                                                                                           | the store's own custom app                                                                                                                                                                                                                         | Exchange eligible credentials for a new token after the returned lifetime (normally 24 hours). A rejected static token needs replacement.                                                                                                                                           | token deleted; guide links the app's uninstall page                                                                                                                                                                     | m5-verify    |
| Webhooks                                         | link | none; the card opens Automations › New trigger › Webhook (L18 §5.6) and lists the webhook triggers that exist                                                                                                                                                                                            | none (not an account)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | —                                                                                                                                                                                                                                                  | —                                                                                                                                                                                                                                                                                   | —                                                                                                                                                                                                                       | —            |

**Fixed variables of a local server.** `mcp.launch.settings` holds switches of the program that are the
same for everyone, such as the one that turns its telemetry off. They are public, so the review of the
launch shows no value to fill in, and nothing masks them in the output. A credential never goes there:
it comes from the vault under `envKey`. A local server without `envKey` connects with `none`.

**Public drift checks (R691).** Run `pnpm check:integrations` to replay the dated public
record offline. Use `--weekly --live` or `--release --live` for an explicit network run.
Use fixed HTTPS GET targets, no redirects, no authentication and no response text in the
report. Validate every address in one DNS answer before a connection. If a route is
unreachable, try the other approved address family once under the original deadline.
Do not repeat certificate errors, HTTP responses or invalid metadata (R2241).
A change in a required public capability fails the check. Report release choices
by original method index, preserving R64 order. Missing evidence and a network outage
cannot count as a verified fallback. The report includes a proposed issue for the
release operator. With `--release --live --candidate=<new-file.json>`, create a separate
catalogue for review (R2242). Preserve all original methods, links and endpoints. Set
`verifiedMethod` only for a supported public path, clear stale selections and mark failed
entries. Never overwrite a file. Retain the failing exit code on drift. Publishing,
scheduling, inclusion in a signed build and authenticated smoke are separate steps.
On discovery for an existing grant, compare the actual registration method against
the expected issuer and capabilities. A failed registration binding requires the
account error and add-server recovery of §6.

**Discovery evidence (R570–R572).** See the [public checks](../../research/integrations/discovery.md)
and the per-entry reports there. An advertised method is a candidate. Check the
exact resource, trust binding, public-client support and configured registration
before selecting it. Do not infer that a DCR endpoint accepts an anonymous
desktop client, or that a second resource accepts the first grant. Never send
a stored secret on a new path without its own consent. Keep existing alternatives.
Google's three Workspace resources did not establish a registration-free
path for Koda. Use the registered or BYO client. Warn before revoking a Google
grant because sibling grants in the same project may be lost. Never use the
Asana MCP token as an event API credential. Event access needs its own app.
No public response establishes safe automatic revocation of just one host family.

The six `recommended` entries are Notion, Linear, Sentry, Supabase, Vercel and Datadog.

**Restrictions that remain, and why (R58).** Each is the vendor's term or the user's own choice;
the UI says which:

| Restriction                                                                                                            | Basis                                                                                                                                                          |
| ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gmail and full-Drive scopes through Koda's own client wait for Google's verification and assessment                    | Google API Services User Data Policy (vendor terms); the BYO client path works meanwhile                                                                       |
| Discord and WhatsApp act only as a bot / business number, never as the user's personal account                         | Discord Terms (automated user accounts are prohibited); WhatsApp Business terms (the Cloud API serves business accounts only)                                  |
| WhatsApp messages to a person outside the 24-hour customer-service window must use an approved template                | WhatsApp Business messaging policy; the tool returns `integrations.whatsapp_template_required` with the template picker instead of failing silently            |
| WhatsApp inbound messages need a reachable address                                                                     | the Cloud API delivers inbound messages only by webhook; Koda offers the tunnel or the relay opt-in (L18 §5.7.2); outbound works without it                    |
| YouTube transcripts only for videos the user's channel owns (captions API)                                             | YouTube API Services Terms; Koda does not scrape watch pages                                                                                                   |
| Microsoft 365 through Koda's own Entra app waits for its registration; a work tenant may require administrator consent | Microsoft publisher verification (vendor) and the tenant's consent policy (the tenant administrator's choice); the user's own app registration works meanwhile |

A GitHub personal access token may expire. Koda cannot revoke an OAuth App
token (no client secret). The connect dialog states this before the user starts the device flow,
and the disconnect confirmation repeats it with the link to revoke on github.com (keys
`integrations.github.revocation_notice`, `integrations.github.revoke_manually`).

### 5.2.1 An app of the person's own, step by step (R5823, R5824)

A sign-in that needs an app goes through the steps of §5.1.1 and ends in the browser. One sentence
above them says that the person makes the app at the vendor, and only once. What the vendor's console
asks for comes from the same values that the sign-in will send (R5940):

- `redirects`: the three addresses of `KODA_OAUTH_REDIRECTS`, in the spelling of `redirectHost`;
  `redirect`: the first of them, for a console that takes one address (Zoom, Bitbucket).
- `scopes`: the scopes of the method and of all permissions of the entry, each once. An app that has
  only what is on at first would refuse the access that the person turns on later.
- The manifest of Slack goes into the address of the page.

The client ID follows, and the client secret only where the vendor asks a desktop app for one
(`confidential`). Then the person continues, and the browser opens. A method that has a supplied
client (§5.3.1) has no steps.

A redirect with `localhost` changes only the address that the vendor sees. The listener stays on
127.0.0.1 and answers only to the host name of its own redirect (L15 §5.8).

### 5.3 CIMD document and pre-registered clients

**Activation (R553, supersedes the M5 timing in R49 and L29 §11).** The project
domain, application registrations and review settings are external. Until provisioned,
leave the public configuration unset, skip that client during selection and do not
publish metadata. Keep the document template, generation and validation testable using
an isolated fixture. Validate the generated document again before publication. A fixture
does not establish that an issuer accepts Koda. The following requirements apply to
the configured deployment.

After reviewing the constant, run `node --experimental-strip-types scripts/oauth-client.ts`
at the repository root (R2259). Linked checkouts resolve to the same project root.
It uses only the configured URL, creates a new
`site/oauth/client.json` and never replaces an existing document. An absent or
invalid URL stops generation before creating the directory. Review the resulting
file and run `pnpm check` before enabling publication. Generating a local file does
not register a client, deploy the site or establish issuer acceptance.

- `KODA_CIMD_URL` = `https://<project domain>/oauth/client.json`, a constant in `src/contracts`.
  The project domain is a custom domain owned by the project (not a personal account path), set as
  the GitHub Pages domain of a repository under a GitHub **organisation**; the domain name and the
  organisation are chosen by the maintainers before enabling that client (§11). Until that decision the URL is unset and no deployable document is present. The test build validates the pair and all three exact callbacks. The file is published from
  `site/oauth/client.json` by a Pages workflow (L29).
- Change control: branch protection on the default branch with required review, and a CODEOWNERS
  entry for `site/oauth/` naming at least two maintainers. A CI test (L29) parses the file and fails
  unless `client_id` equals `KODA_CIMD_URL` and every `redirect_uris` entry is one of
  `KODA_OAUTH_REDIRECTS` (loopback only).
- Migration: if the domain ever changes, the new URL is a new client id. The old URL keeps serving
  its document unchanged for 12 months after the release that switches, so existing grants keep
  refreshing; accounts that used the old client are asked to reconnect once (inbox) during that
  window.
- Content: `{ "client_id": KODA_CIMD_URL, "client_name": "Koda", "client_uri":
"https://<project domain>/", "logo_uri": "https://<project domain>/oauth/logo.png",
"redirect_uris": KODA_OAUTH_REDIRECTS (the three fixed loopback ports of L15 §5.8),
"grant_types": ["authorization_code", "refresh_token"], "response_types": ["code"],
"token_endpoint_auth_method": "none" }`.
- It is a public client: anyone can present this client id. Protection comes from PKCE, the
  loopback-only redirect and the user seeing the consent screen; Koda never claims otherwise.
- The GitHub OAuth App and GitLab.com application are registered by the maintainers under the
  project organisation and supplied as §5.3.1 says. No client secret is shipped, apart from the value
  that Google issues with the id of a desktop app (§5.3.1).
- L15 uses the CIMD client and pre-registered clients only for resources a catalogue entry binds to
  that issuer (or same-site user servers, L15 §5.8).

### 5.3.1 Clients that a build or an installation supplies (R5825, R5826)

Koda ships without a registered app at any vendor, and never invents an id. Whoever registers one
supplies it in a file, and the browser sign-in of that vendor opens without a change of code:

- `resources/catalogue/oauth-clients.json` is part of the build. A build that cannot read its own
  file does not start.
- `<data directory>/oauth-clients.json` belongs to the person who runs Koda. It wins for each vendor
  that it names. A file that cannot be read as this schema is left aside and logged as
  `integrations.clients_ignored`, without its content, because every other way to connect still
  works. Koda reads both at start.

Both have `{ "version": 1, "clients": { "<vendor>": { "clientId": "…" } } }` with the vendors
`google`, `microsoft`, `dropbox`, `zoom`, `github`, `gitlab`, `vercel` and `pagerduty`. An unknown
name makes the file invalid. For Vercel and PagerDuty the id is the address of a published client
metadata document (§5.3) or the id of a client that the vendor admitted. One Google client serves
Gmail, Calendar, Drive and YouTube and has a `clientSecret` too: Google issues it with a desktop app,
asks for it in the token exchange, and says that such an app cannot keep it secret. Koda keeps it in
the vault from the first sign-in, sends it only to Google's token and revocation endpoints, and
replaces it there when the file has a new value.

The steps to register each app, with the exact redirects and scopes, are in the
[maintainer guide](../../research/integrations/client-registration.md).

### 5.4 Multi-account model

A saved account may outlive its catalogue entry. Exclude that integration from
native discovery, retain its record and continue resolving valid integrations.
Still reject conflicting live definitions (R785).

Keep the selected account even when a new default becomes available. Recheck the grant,
effective classes, selected tool, configuration and arguments after waits. A removed
account aborts managed MCP and native calls immediately, including while revocation is
pending. A prompt for reconnection belongs to the run so replacement of the old credential
cannot cancel it. Keep at most one prompt per failed operation, including a 401 delivered
by the active peer. Never resend the operation after sign-in (R783).

For external instructions, parse the saved account, chat and sender with the same field
constraints as the bridge delivery. Require a unique receipt matching the run, session
and conversation. Reply eligibility also requires the original message and an unambiguous
target and sender (R784).

- Each account has its own credential (grant or secret ref) and its own client instance: one
  octokit/gitbeaker instance or one MCP client connection per account. OAuth client registrations
  (L15 `mcp_oauth_clients`) are shared as L15 §5.8 binds them (catalogue clients per bound
  resource, DCR clients per server origin); tokens never are.
- Exactly one default per integration while any account exists (partial unique index). The first
  account is the default; removing the default promotes the first `connected` account by
  `connected_at`, else the oldest. Order: default first, then oldest (R730). Core and renderer use the same summary:
  keep an explicit default, otherwise choose the oldest healthy account even when
  rows arrived out of order. Include every account in the attention state, the set
  of agent ids and the earliest connection date.
- An account is reachable by an agent only if the agent is in `integration_account_agents` for it
  **and** the agent's `integration_grants.access` is not `off`. `integration_account_agents` is not
  covered by the row MAC (the grant row is); a same-user process could add an agent to an account,
  which still needs a grant other than `off` — the residual L03 §7 T15 and L09 §5.19 name (core5#8).
- Consistency (Core-enforced, same as the store's `grantAgent`/`revokeAgent`/`syncAccess`):
  setting access from `off` to `read`/`write` adds the agent to the default account when it is on
  none; selecting `off` removes it from every account; an agent added to an account with access `off`
  gets `read`.
- Tool routing: an agent with one usable account calls tools unchanged. With two or more, Koda adds
  an optional `koda_account` argument to that integration's tool schemas. Its enum values are the
  usable `acc_` ids (never handles, which the vendor controls); the argument description maps each
  id to a sanitised label (`name · handle`, control and formatting characters removed, ≤ 40
  characters, wrapped as untrusted text). If a server tool already has a parameter named
  `koda_account`, that tool is exposed only for the default account and the collision is logged.
  Omitted → default account if usable, else the first usable in order. The argument is removed
  before the call reaches the server.
- Search matches account `name` and `handle` (served in `Integration.accounts`).

When the agent itself is deleted, retire the signed version of every affected grant key
with the agent, budgets and guardrail rules. Include the grant keys in the revocation
overlay when the vault is locked and reconcile on unlock (R589).

R790. Removing an agent from its last account resets access to off. Subsequent
membership starts at read with approval required and without a reply exception.
An import or foreign restore clears host grants and connection credentials.
Accounts retain their identities for reconnect and start expired with reason
`secrets_unreadable` (R1313). A check returns that expired identity without probing until reconnect restores its connection details (R2191). An explicit off resets both switches. A device cannot restore a missing link.
Recheck membership, the grant and its version in the transaction that commits
a change. Only the effective signed grant may authorize a call. While locked,
a stored value can bound an overlay reduction but cannot authorize a call.
A missing grant represents off. Retire its version on account removal through
the covered deletion protocol. See [ADR 0067](../../adr/0067-integration-permissions.md).

R1270. Agent deletion and its recovery publish affected integration views
and refresh tools in the transaction that removes grants and memberships.
Skill requirements consult the effective grant and the same per-agent
account query as tool routing. This avoids building the entire integration
catalogue for every skill and excludes expired or unrelated accounts.
Tool dispatch still checks the chosen account, scopes and definition.

R793. Scope patterns match the whole original tool name. Intersect matching
permissions and union risk classes. For an MCP tool, every eligible account
must have an enabled and approved definition of the expected hash. The model
can select only an account eligible for this exact definition. Repeat the
lookup before dispatch and withhold the tool if none qualify. A name collision
keeps the vendor property intact on the default account only.

The run's projected schema reaches context assembly together with its classes.
Reading the unscoped settings detail again would discard account selection or
expose options from another agent (R1230).

### 5.5 Scopes and grants

Approval and dispatch derive MCP hints, immutable raises and transport
defaults with the same class function as discovery. A catalogue read-only
declaration removes only the inferred write. Explicit user or catalogue classes
still apply (R749).

- `Integration.scopes` = catalogue scopes; `granted` = the scope policy (catalogue
  `defaultEnabled` overridden by `integration_scope_policy`). A disabled scope removes its tools
  (glob match on tool names) for every agent at once.
- If an OAuth account lacks a required scope, enabling it marks the account
  `expired` with reason `missing_scope`. A detached account still belongs in
  the reconnect list but keeps `secrets_unreadable` until reconnect (R2272).
  Changing permissions cannot restore the missing connection details or
  trigger another expiry event for that account. The dialog opens for the
  default affected account. Authorization requests the union of enabled scopes.
- Access mapping: `read` exposes tools of enabled scopes with `access: 'read'`; `write` exposes all
  enabled scopes' tools. A vendor tool matched by no catalogue scope's `tools` patterns is exposed to
  no agent (deny by default, L00 principle 7) and is listed in the drawer as "not covered by a
  permission"; a later catalogue release can assign it. Risk classes = L15 §5.7 ∪ the scope's `riskClasses` ∪ the matching
  `toolPolicy.classes` (minus `write` when `toolPolicy.readOnly`); `risky` scopes add `send` at
  least. `askFirst = true` makes L09 return `ask` for every non-`read` tool call through this
  integration by this agent; `askFirst = false` defers to the agent's mode.
- Defaults: a newly allowed agent gets `read`, `askFirst = true`.
- External-instruction runs (L09 §5.6.1 owns the rule): the delivering account's **read tools** are
  its exposed tools whose resolved classes are a subset of `{ read, network }`; L09 exposes them to
  such a run but asks on every call (`external_read`), and exposes its `replyTool` under L09 §5.6.4.
  No catalogue flag changes that set.
- Tool changes: integration servers are created with `auto_accept_tool_changes = 1` (L15 §5.6), so
  vendor description edits that do not add risk classes are accepted and logged. New tools and
  class-raising changes wait for review, with at most one batched inbox item per integration per
  day covering all its accounts; until reviewed those tools are hidden.

R791. Compare the complete space-delimited scope tokens. Enabling a permission
requires every listed OAuth scope on each OAuth account. Mark only the affected
accounts for reconsent. For API credentials, claim the probed secure form in a
transaction bound to the account identity and site. Accept only an unclaimed
UI form for `integrations.apiCredential` with one `token` field. Recheck the
purpose and ownership before committing. Use the separate account
owner suffix `:api` for replacement, removal and disconnect so neither credential
can delete the other.

### 5.6 Refresh, expiry and health

An OAuth account in `error` (`unreachable`) is checked again every ten minutes, and when it was
left unchecked by the sign-in also by "Check connection" in its menu. Nothing else would do it: its grant is not refreshed
while nobody uses it (R5836).

On first use of a native OAuth grant generation, including after restart, require a matching identity before returning credentials. A transient failure allows retry without exposing the unchecked credential (R844).

Discard probe results if the connection or credential changed during the request. Coalesce concurrent checks and publish a notice only on a reason transition (R842).

A returned MCP `isError` breaks the transport failure streak but cannot clear
`unreachable` or move the successful-use deadline (R2281).

Start background checks only outside safe mode and while the vault is unlocked (R1900).
Use the most recent connection, check or successful use as the idle baseline. Dispatch
simultaneous idle probes in account ID order at least one second apart. A due GitLab
rotation takes priority over the next idle probe. Recheck the account at dispatch,
cancel pending work on shutdown and resume overdue work on unlock.

- OAuth grants refresh per L15 §5.8. Device-flow GitLab tokens refresh at 80 % of lifetime.
  Schedule refreshable OAuth accounts five minutes before expiry, or halfway through a
  lifetime of five minutes or less. Resume overdue deadlines on startup and unlock.
  Use the same single-flight operation as interactive requests (R2173).
- Token and secret-URL accounts are probed (identity call, or MCP `ping` + `tools/list` when the
  identity is `ask`) at most every 6 h while idle and on any 401/403.
- `gh`/`glab` accounts read the token on each client creation without caching it (R890); a non-zero
  exit marks the account `expired` with `cli_logged_out`.
  Both are looked for on the search path of the app and then, on macOS and Linux, in
  `/opt/homebrew/bin` and `/usr/local/bin`: an app that starts from the Dock has neither on its path
  (R5839).
- GitHub `X-GitHub-SSO: required` → `error` + `sso_required`, with a reviewed static sign-in
  action. Never display the header URL (R896). A successful automatic identity probe cannot disprove a repository-specific denial. A later successful `checkAccount` clears the state (R2192).
- A run that calls a tool through an account that is `expired` (needs a sign-in) enters
  `waiting_input` with a sign-in request linked to the reconnect flow (R5); an account whose
  secrets cannot be read because the vault is locked holds the run with reason `credentials`
  (L00 §5.1) until `vault.unlocked`.
- **Run-time expiry (R1840, R3038).** Release the running slot on expiry and link sign-in to
  the selected account in Integrations. Native Forge also checks the active checkout, step and
  account identity before requesting sign-in or vault unlock. Verify a forge 401 or
  permission denial against the selected account. A successful identity check
  leaves the account usable. Start a sign-in wait for that step only after
  confirming expiry (R4020). Only a local desktop reconnect committed for that
  account, external identity, region and site answers the request. Recheck
  the signed grant, membership and live run. A health probe alone cannot answer. Expire on
  cancellation, pause, removal, loss of access or after ten minutes. The time limit of the
  tool does not run while the person signs in (L08 §5.6, R5859). Preserve the original failure after reconnect. Never replay the operation automatically.

### 5.7 Disconnect

Finish the account revocation attempt before host calls. After a failed remote attempt, detach only the original grant in the local removal transaction (R845).

Slack user credentials from the secure form and the non-rotating BYO flow
authorize the fixed Slack Web API origin at adoption as well as the MCP resource.
Call GET `https://slack.com/api/auth.revoke` once with only the access bearer,
through the guarded integration sender. Require HTTP success and both `ok` and
`revoked` true. Never rebind older secrets on removal (R2200).

An unavailable endpoint or unsuccessful account revocation leaves a failed
inbox item scoped to the integration when removal commits. Its public guidance
survives the account activity cascade without an account name, identifier or
credential. Wipe failures carry the same vendor and link. Select GitHub token
or OAuth application settings by method, or a bundled public vendor guide.
Never use the configured host or the grant endpoint as guidance (R2201). A disconnect that races an outstanding refresh must include the successor in the vendor result. If its status remains unknown, keep the same manual guidance at disconnect even when the original pair was revoked (R2213).

Per account, in order:

1. Stop its MCP connections and client instance.
2. Revoke its own credential per §5.2 (failures are logged as an activity row, never block).
3. Revoke each of its host grants at the vendor per §5.11 "Revocation", whether or not the host is
   reachable: with `revocation = 'endpoint'` the row becomes `revoked` (and is deleted with the
   account below); with `manual` or a failed endpoint call it becomes `revoke_owed` and is kept with
   `account_id` set to null when the account row goes, shown in L24b's `HostOwedView` with its
   `account_label` and the vendor's revoke link until `integrations.confirmHostGrantRevoked`. A
   `copy` row (`revocation = 'none'`) cannot be revoked remotely: it becomes `revoke_owed` the same
   way, shown with the vendor's rotation link, and follows the `manual` path (kept until
   `integrations.confirmHostGrantRevoked`). The host's own vault delete is owed separately (`hostlink.vault.delete`, L24b) and never delays this.
4. Before the account row is deleted, in the same transaction, call the task-sync port of L17
   (`taskSync.onAccountRemoving(accountId)`, L17 §5.10.7) so linked tasks are unlinked and their
   unsent outbox rows are recorded as `dropped` before the cascade. Call L18's port of the same
   name too (`EventsPort.onAccountRemoving`, L18 §3.4), which pauses the automations that use the
   account. The events of step 6 are bus only, so nothing durable may depend on them (R4110).
5. Delete its secrets (`secrets.deleteOwned`, L03), its `integration_host_grants` rows in
   `revoked`, its agent links and activity, then the account row (`revoke_owed` host-grant rows
   survive through `ON DELETE SET NULL`).
6. Reassign the default (§5.4) and emit `integration.account_removed`. Git profiles that point
   at it keep the id and show the "needs sign-in" warning (L20). When the last account goes, every
   `integration_grants` row of the integration becomes `off` (the UI's `syncAccess`). Disconnect all
   repeats this for each account.

"Delete all data" (L02, L26) calls `revokeAll()` first: the revocation step above for every
account, best effort, failures returned to the wipe's result list (with the manual-revocation link
for GitHub OAuth App tokens, PATs and keys Koda cannot revoke); rows and secrets are then deleted by
the wipe itself. Keep the optional `integrationId` and public `revokeUrl`
through the L02 restart marker and audit event (R2187). For an OAuth account, visit each member of its token pair once, refresh
token first. Leave local account, client, and grant rows in place. Exclude these grants from
the standalone server pass. A failed revocation must be visible to the wipe. Switching a
duplicate to another method detaches its old grant in the account transaction without
vendor revocation. Keep shared registrations until the last reference disappears (R738).

### 5.8 Identity

R763. On the reviewed hosted Notion endpoint the optional
`notion-get-self` call takes no parameters. Use the workspace ID as
the external ID so the independent REST bot credential can match it.
Normalize UUID punctuation and case on both paths. If a session lacks the
tool, retain the naming flow but never infer a REST identity from a label.
Malformed or ambiguous self responses cannot prove account identity. They are no proof against it
either: an error of the tool, such as a limit, or an answer that cannot be read counts as a missing
answer and never expires an account. An account that is out of use and whose workspace Koda once
knew stays out of use until the vendor names that workspace again (R5836).

**The access that a person approved is kept (R5836).** The sign-in is over when the vendor has issued
the grant. What follows, who the account is and which tools it has, can fail for reasons that pass:
a server that sleeps, an API that the owner of the client has not switched on, a limit. Such a
failure no longer throws the grant away. The account is stored with what is known, its state is
`error` (`unreachable`), its external ID is its own ID, and the dialog says what is missing
(`integrations.connected_unchecked` with the reason). Agents, tools and the Core's own readers use only
`connected` accounts, so nothing acts with an access whose owner Koda has not seen. The next
successful check completes it: it stages the tool list of an MCP server as the connect would have,
takes the identity that the vendor names as the first one, and publishes
`integration.account_reconnected`. If that person is connected already, the account keeps its own
ID and both stay. Only a refusal of the grant itself (`integrations.account_expired`,
`mcp.auth_required`) or another person on a reconnect (`integrations.account_mismatch`) still
revokes and erases it.

The first answer of a remote MCP server may take 60 s, because servers sleep. All others have 15 s.
An account without an identity of its own counts against the limit of §5.10 before the browser
opens, not after the person has signed in.

A YouTube grant without a channel belongs to the Google account and is connected without a name of
its own, and a Zoom user without a `display_name` is named by the address, else by the ID (R5837).

Read the optional GitHub or GitLab `avatar_url` as untrusted metadata. Ignore malformed values (R2194). Fetch a forge avatar through the media allow-list after adoption. Remove query parameters and fragments and store at most 256 KiB as a raster image. A failed download leaves a usable account without a picture (R843).

Both Dropbox OAuth client methods request `account_info.read` to verify the connected
account before committing a grant. File read and write scopes do not imply access to
that identity endpoint (R740).

`native`: GitHub `GET /user` (+ `/user/emails` primary when `email` is null), GitLab `GET /user`.
`tool`: the catalogue names an MCP tool (e.g. a "whoami" tool) and a field map; the call uses the new
grant only. `ask`: the success step asks for a name and handle (prefilled with the integration name
and the host). Avatars are fetched once by the Core, size ≤ 256 KiB, stored as a blob.

### 5.9 Activity log

After the approval and input checks, start activity before acquiring the MCP
session. A failed acquisition ends that same row. Count transport failures during
acquisition toward the three consecutive failures in §4.1 (R2280).

A peer's `isError` result is a failed activity even if it arrived on a valid
transport. The result still reaches the caller for review (R755).

A call records routing identifiers only. The cursor continues below the last timestamp and activity id even if newer activity arrives (R840).

Use `integration.activity.*` with the tool identifier as `title` for tool
events. Account events carry no title. A revocation attempt says nothing
about completion. Translate status reasons, form purposes and the host risk
message in the renderer (R743).

Every tool call routed through an account writes one row at start (`pending`) and updates it at the
end (`success`/`failure`). `action_key` is `integration.activity.tool_call` with params `{ title }`
(the tool's title, else name) and an optional short `target` the tool result declares (e.g.
`#412`); native connectors use specific keys (`integration.activity.pr_opened`, `…pushed`,
`…review_submitted`, `…job_rerun`). System rows: `connected`, `refresh_failed`, `revoked`.

**Items a run creates at the vendor.** When an integration tool call creates a vendor item (a
comment, message, issue, post or reply), its result names the item: the native connector returns
`{ vendorItemId }` from the vendor's response, and for MCP tools the catalogue's `toolPolicy`
row names the result field that holds it (`createdIdPath`, a JSON pointer into the structured
result; absent → no id is reported, and L18 §5.12 "No id reported" then recognises the echo by the
account's own actor within the run's window). L16 passes `{ source, accountId, vendorItemId, runId }` to
L18's loop-guard record (L18 §5.12, §5.7.3), which recognises the same item when the vendor later
reports it as an event, so an automation never retriggers itself through the vendor.

### 5.10 Limits

| Item                         | Value                                                            |
| ---------------------------- | ---------------------------------------------------------------- |
| Accounts per integration     | 10; an 11th connect fails `integrations.limit_reached`           |
| Concurrent connect flows     | 1 per integration, 3 in total                                    |
| Device code polling          | the service's `interval` (min 5 s), slowed by 5 s on `slow_down` |
| Browser flow timeout         | 10 min                                                           |
| Activity shown in the drawer | 5 newest; full list paged by 50                                  |
| Identity probe timeout       | 15 s                                                             |

### 5.11 Host runs (remote-core mode, R29, R50, R62)

A local desktop `integrations.get` can return `owedHostGrants` after an
account is disconnected. Include only unresolved revocations for the requested
integration that no longer appear under a live account. A row retains the account
label and integration id along with the public host grant. Do not include a vault
reference, token or revocation endpoint credential. The field is absent for paired
readers. Successful confirmation removes that row from the next projection (R751).

**Confirmation (R565).** Enabling host access without confirmation returns the
`integrations.host_token_risk` message and a single-use challenge bound to the local
client, account and current credential. Only a second local request with that challenge
can commit the change. Cancellation, disconnect or credential replacement invalidates
it. Disabling needs no challenge. No copy is queued during review.

**M5 boundary (R1030, ADR 0088).** The local desktop must confirm within five
minutes. A newer review supersedes its predecessor for the same client and account.
Bind approval to the current credential revision. Recheck account identity, client,
grant generation and the installation before adopting a second grant. Only a reviewed
family-specific policy may use automatic revocation. A manual or copy obligation
survives disconnect, with a link supplied by reviewed policy. A failed endpoint call
retains the sealed material for retry. A manual confirmation cannot clear it.
The public account projection excludes revoked rows and all secret references.

A run on a remote-core host (L24b §5.12) may use every integration; this section decides which
credential may leave the desktop and how the rest is reached. L24b owns the transport (§5.20) and
the host vault (§5.33.3).

**What a host Core does with it (R4974, R4975).** An integration works on the host when every
account that the agent may use there may travel. One account that stays keeps all tools of this
integration at the desktop, because a model picks the account with each call and one tool has one
place. `postgres` and `vercel` `set_env` stay because they need a page or a form of the desktop. The
values come from the same place as those of a local call, so an account that signed in through a
vendor's MCP server and has a native API works as well. Until AC 30 is built, remote-MCP
integrations also stay at the desktop, whatever their token.

- **Which integrations.** All kinds. Native connectors (N, B) and remote-MCP integrations (R) run
  on the host when their credential may travel (below): the host Core calls the vendor API, or
  connects to the vendor's MCP URL with the same resource and audience. Every other integration
  tool, and every tool whose credential may not travel, runs on the desktop through
  `home.mcp.call` (L24b §5.20) while the link is up; local MCP integrations (L) always do, because
  they talk to software on the desktop.
- **Routing and grants** are evaluated on the desktop at dispatch: the agent's `integration_grants`,
  the account chosen for each tool (§5.4) and the enabled scopes go into the run bundle's `tools`
  (L24b §5.15). The host never chooses an account; a grant change takes effect with the next bundle.
- **Which credential is sent.** An **access token** with a known expiry of at most 2 h, obtained
  or refreshed on the desktop: OAuth and device-flow tokens of native connectors (GitLab, Google,
  Dropbox, Zoom, Bitbucket OAuth) and **MCP access tokens** of remote-MCP integrations (L15
  grants), each bound to its resource. It travels only in `hostlink.runs.credentials` and lives in
  the host Core's memory (L24b §5.10). Never sent: refresh tokens, client secrets, `gh`/`glab` CLI
  tokens.
- **Non-expiring credentials** (GitHub device-flow and OAuth App tokens, PATs, API keys, bot tokens,
  secret URLs, connection strings, any token without an expiry) are not sent; their tools run
  through `home.mcp.call` instead, unless the user turns on "Allow on hosts" for that account
  (`integrations.setAllowOnHosts`, local-only). Turning it on first shows
  `integrations.host_token_risk`: the credential works until revoked, a compromised host can copy
  it, and Koda cannot revoke a GitHub OAuth App token. The switch is shown per account in the
  drawer.
- **Refresh stays on the desktop.** L24b refreshes short-lived tokens 5 min before expiry while the
  link is up; while it is down an expired token makes the tool fail with `host.credential_expired`
  (retryable) and the run continues.
- An account that is `expired` or `error` at dispatch is left out of the bundle; its tools fail on
  the host with `integrations.account_expired`, and the sign-in happens on the desktop.

**Autonomous hosts (L24b §5.33, R62).** An automation installed on a host runs while the desktop
is off, so `home.mcp.call` and desktop refresh are unavailable. For each account an installed
automation needs, the automation's install dialog shows one of these, per account. Koda has one
answer to what an account does on a host that works alone, and both the check of an install (L18
§5.13.1) and that dialog read it (R5135): `grant` (the host has a sign-in of its own), `copy` (a copy
of its key is there), `allow` (a copy could be, after "Allow on hosts"), `sign-in` (the host needs
its own), `here` (its tools wait for this computer) or `never` (it cannot work there). The first two
and `here` do not keep an automation on this computer:

| Credential of the account                                                 | How the host gets it                                                                                                                                                                                                                                                                                                                                                                                                        | Row in `integration_host_grants` |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| Non-rotating credential (API key, PAT, bot token, connection string, S2S) | a copy pushed to the host vault with `hostlink.vault.put`, scoped to the automations that use it; requires the account's "Allow on hosts" (same risk text)                                                                                                                                                                                                                                                                  | `copy`                           |
| OAuth grant (native or MCP) whose vendor rotates refresh tokens           | a **separate grant for the host**: `integrations.authorizeHost` runs a normal connect flow on the desktop with the same client, checks the identity equals the account's `external_id`, records the grant (initial refresh token kept only for the owed first push and revocation, below) and pushes it to the host vault; the host refreshes it itself, so the desktop's and the host's tokens never rotate each other out | `oauth-grant`                    |
| OAuth grant whose vendor does not rotate refresh tokens                   | the same separate grant (simpler to revoke independently); no copy of the desktop's refresh token is ever made                                                                                                                                                                                                                                                                                                              | `oauth-grant`                    |
| `gh`/`glab` CLI login                                                     | not copied (it belongs to the CLI); the dialog offers a separate device-flow grant for the host (`oauth-grant`) or a PAT copy                                                                                                                                                                                                                                                                                               | either                           |
| Local MCP integration (L)                                                 | unavailable to the host while the desktop is off: the automation's runs that call it fail that tool with `host.home_unreachable` and the install dialog says so; the user can add the server on the host instead (L15 §5.15)                                                                                                                                                                                                | —                                |

The separate API credential of an account is a further `copy` with a record of its own (§5.13).

A vendor whose OAuth does not allow a second grant for the same client and user (recorded by the
m5-verify record) gets `integrations.host_grant_unsupported` and the copy option with its risk
text.

**Host grants are recorded on the desktop (R79, edge4#11).** `authorizeHost` runs the connect flow
on the desktop, checks the identity, and in one transaction inserts the `integration_host_grants`
row (`push_owed`) and stores the **initial** refresh token and client registration under
`revoke_secret_ref` (L03 vault, owner `integration_host_grants:<ihg_id>`). L24b pushes it with
`hostlink.vault.put { kind: 'oauth-grant', oauth: { grantId } }`, owed until acknowledged
(`host_vault_index.state = 'put_owed'`, L24b §5.33.3); the ack moves the row to `active`. A link
drop between the token exchange and the ack therefore loses nothing: the put is repeated at the next
link. After the first push the host refreshes the grant itself and the desktop never uses
`revoke_secret_ref` to refresh, so the two never rotate each other out.

- **Re-push.** Only the owed first push uses the stored token. When the host vault is re-keyed or
  lost (L24b §5.33.3 `key_file_insecure`, `host_key_mismatch`, the orphan timer of §5.33.8), the
  host's live refresh token may have rotated past the stored one, so the row becomes
  `needs_reauthorize` (inbox item "Authorize <account> for <host> again"); the user runs
  `authorizeHost` again. A stale copy is never pushed.
- **Revocation** (disconnecting the account, removing the last install that uses it, turning
  autonomy off, `hosts.abandon`, "Delete all data", `revokeAll`) is the desktop's, at the vendor:
  with `revocation = 'endpoint'` the desktop calls the vendor's revocation endpoint with the
  `revoke_secret_ref` token (RFC 7009 `token_type_hint=refresh_token`), which the m5-verify record
  confirms revokes the whole family for that vendor; with `manual` the dialog shows the vendor's
  revoke link (as for GitHub OAuth App tokens, §5.7) and the row stays `revoke_owed` until the user
  confirms with `integrations.confirmHostGrantRevoked`. One grant is revoked on its own with
  `integrations.revokeHostGrant` (drawer "Hosts" row). The host also deletes its vault entry when reachable (`hostlink.vault.delete`, owed).
  Then `revoke_secret_ref` is deleted and the row becomes `revoked`. A host that is offline or
  abandoned does not delay the vendor-side revocation. A `copy` cannot be revoked by Koda: the
  row becomes `revoke_owed` and the dialog lists it with the vendor's rotation link (L24b
  `HostOwedView`) until the user confirms with `integrations.confirmHostGrantRevoked`.
- `integrations.revokeAll()` includes host grants and returns, per offline host, what remains there
  (copies, manual revocations) with the host name, so the user knows a credential remains until the
  host is reached, its orphan timer deletes it (L24b §5.33.8) or the key is rotated at the vendor.

### 5.12 Native connectors and chat bridges (R64)

A native connector is the Core's own client for a vendor API, used where the vendor offers no MCP
server Koda can connect to. GitHub and GitLab (L20) were the first; §5.2's N and B rows add the
rest. Every native connector has the same shape:

- **Module (R890).** `src/core/integrations/native` binds one guarded client to
  the account and method for each operation. Re-read CLI credentials on demand. Use
  an explicitly reviewed HTTPS origin only for self-hosted GitHub and GitLab.
  REST fallbacks on mixed entries use separate credentials from MCP. Never
  infer permissions from the requested scopes. Return only validated identity
  fields and reject responses echoing credential values. See ADR 0073.
- **Native tool dispatch (R891).** Intersect implemented handlers with the account catalogue.
  Preserve per-tool classes, validate strict arguments before resolving credentials and trim
  results before returning them to the tool pipeline. Native labels must accept the
  same printable text after JSON Schema conversion. Preserve the length limit
  and control character exclusions without relying on a regex flag that the
  schema cannot carry (R2169).
- **Mixed connectors (R892).** Resolve Intercom strictly in its approved region and use separate
  REST methods on Bitbucket and Vercel. Reject an explicit region without an MCP endpoint
  before discovery or login. Only a request without a region can use the default endpoint
  (R3241). Return only confirmed item IDs, never identifiers inferred
  from a prior search.
- **Native file snapshots (R893).** Bind cursors to the account and selection. On changes that may
  affect membership, re-enumerate the selection before replacing the snapshot. Reject incomplete
  listings. Unpack the single HTML document from Drive ZIP exports. See ADR 0074.
- **Native vendor fixtures (R894).** Exercise both catalogue method slots with injected
  registrations. Revoke Trello, Dropbox and Google tokens through only their documented endpoints.
  The Google revocation request sends a form to its approved OAuth origin without an API
  authorization header. Keep sibling-grant warnings and delivery gates in the account flow.
- **Read-only producer probes (R895).** Keep documented future producer reads independently
  testable without changing delivery gates. Validate Telegram bot IDs through a path-bound token
  and keep API-key reads separate from user authorization.
- **Account health hints (R896).** Distinguish CLI logout, rejected tokens and GitHub SSO by a
  bounded reason code. Treat plain authorization denial as missing scope. Never forward vendor
  error descriptions or header URLs.
- **Graph drive references (R897).** Carry both drive and item IDs. Restrict pagination to the
  same Graph operation and store only its opaque delta token. Reconcile after changes or a reset.
  Refuse preauthenticated download redirects.
- **Credential-specific checks (R898).** Verify the GitLab personal token belongs to the probed
  user before reporting permissions. Resolve an Intercom reply author from the account. Never
  substitute a user key for an unavailable project registration.
- **Forge expiry (R899).** Report verified token expiry in UTC milliseconds. Accept a validated
  GitHub expiration header or GitLab personal token date at UTC midnight. Leave the deadline
  unknown when unavailable.
- **Hosts.** The client calls only the hosts in the entry's `native.apiHosts` (plus the account's
  `base_url`/region host); any other URL, including a redirect to another host, fails with
  `integrations.host_not_allowed`. Calls use the Core's HTTP client with the proxy settings of L03
  and a 30 s timeout; `429` and `Retry-After` are honoured with at most 3 retries.
- **Tools.** Declared in the catalogue (`native.tools`: name, scope, classes) and implemented as
  L08 native tools with `origin = 'integration'`, exposed as `<integration-key>__<tool>`. Inputs and
  vendor responses are parsed with Zod; results are trimmed to the fields the tool documents,
  tainted (L09) and size-limited per L08. Each connector ships read tools first; write tools carry
  their classes (`write`, `send` for messages and invitations, `publish` for public links and
  deploy promotion, `spend` for refunds and paid actions, `delete`).
- **Tool sets.**

  | Connector         | Read tools                                                                                                                                                                                                                               | Write tools (classes)                                                                                                                                                                                                                                                   |
  | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `google` Gmail    | search threads, read message (text parts; attachments as blobs ≤ 25 MiB), list labels                                                                                                                                                    | create draft (`write`), send draft or reply (`send`, recipients in `recipientArgs`), label/archive (`write`)                                                                                                                                                            |
  | `google` Calendar | list calendars, list events in a range, free/busy                                                                                                                                                                                        | create/update event (`write`; `send` when it has attendees), delete event (`delete`)                                                                                                                                                                                    |
  | `google` Drive    | search, read (Docs/Sheets/Slides exported to text, other files as blobs ≤ 25 MiB), list folder                                                                                                                                           | upload/update file (`write`), share (`publish`)                                                                                                                                                                                                                         |
  | `google` YouTube  | search, video and channel metadata, playlist items, captions of owned videos                                                                                                                                                             | update video metadata (`publish`)                                                                                                                                                                                                                                       |
  | `discord`         | list guilds and channels the bot is in, read recent channel messages                                                                                                                                                                     | send message or reply (`send`), add reaction (`write`)                                                                                                                                                                                                                  |
  | `whatsapp`        | list recent conversations received through the bridge, message templates                                                                                                                                                                 | send text within the 24 h window, send template (`send`)                                                                                                                                                                                                                |
  | `postgres`        | list schemas and tables, describe table, `query` (one parsed read-only statement), `explain`                                                                                                                                             | `execute` (`write`; classes from the parse tree, `delete` added for DDL, `DELETE`, `TRUNCATE` and anything unclassifiable), only while the write scope is on                                                                                                            |
  | `bitbucket`       | L20 forge reads (repos, PRs, pipelines, diffs)                                                                                                                                                                                           | L20 forge writes (PR, comment, review, re-run)                                                                                                                                                                                                                          |
  | `trello`          | boards, lists, cards, card comments, search                                                                                                                                                                                              | create/move/update card, comment (`write`), archive card (`delete`)                                                                                                                                                                                                     |
  | `dropbox`         | search, list folder, read file (text, else blob ≤ 25 MiB)                                                                                                                                                                                | upload (`write`), create shared link (`publish`), delete (`delete`)                                                                                                                                                                                                     |
  | `microsoft`       | search, list drive folder, list site libraries, read file (text, else blob ≤ 25 MiB); Outlook: search messages, read message (attachments as blobs, ≤ 25 MiB in all), list folders, list events of a range; Teams: list chats, read chat | upload (`write`), create sharing link (`publish`), delete (`delete`); create draft, archive, move message (`write`), send draft, reply (`send`); create/update event, answer an invitation (`send`), cancel/delete event (`send`, `delete`); send chat message (`send`) |
  | `zoom`            | list meetings, meeting details, cloud recordings and their transcripts                                                                                                                                                                   | create/update meeting (`write`; `send` when it emails invitees)                                                                                                                                                                                                         |
  | `shopify`         | products, orders, customers (fields per scope), inventory levels                                                                                                                                                                         | update product or inventory (`write`), fulfil order (`write`), refund (`spend`)                                                                                                                                                                                         |
  | `vercel`          | projects, deployments, build and runtime logs, environment variable **names**                                                                                                                                                            | redeploy (`write`), promote to production (`publish`), set environment variable (`write`, value through a Secure Form)                                                                                                                                                  |
  | `intercom-rest`   | conversations, contacts, articles search                                                                                                                                                                                                 | reply to conversation (`send`), add note (`write`)                                                                                                                                                                                                                      |

  Exact tool names, input schemas and vendor field lists are fixed by the M0 spike per connector
  and recorded in its evidence file; the classes above are the minimum (the catalogue can only
  raise them).

- **Knowledge reads (L13 §5.1).** The `google` Drive, `dropbox` and `microsoft` clients also expose,
  as port calls for L13's sync (not model tools, so no taint or tool budget applies until L13
  ingests the bytes), `changes(accountId, scope, cursor?) → { changes, cursor }` (Drive
  `changes.list` with a page token, Dropbox `list_folder/continue`, Graph `delta`) and
  `fetchFile(accountId, fileId) → { blobId, contentType, exportedAs? }` (export for Google Docs,
  Sheets and Slides; download otherwise; ≤ 25 MiB). Both call only the hosts of `native.apiHosts`,
  use the account's grant and fail with the account's error codes (§6).
  When L13 has no cursor, enumerate the scoped files afresh before issuing
  a continuation. Report incomplete listings explicitly. After a selection
  change the old cursor and its deletion list cannot describe the new scope
  ([L13 §5.1](L13-knowledge.md#51-sources-and-connectors), R548).

- **Native transports.** Use one guarded requester per forge account and the extended
  PostgreSQL protocol with a bounded cursor. Verify the packaged parser and network
  adapters as described in [ADR 0057](../../adr/0057-native-clients.md).
- **Postgres specifics (edge4#15).** The read-only guarantee does not rest on the transaction alone:
  - **One statement per call.** Both tools send the SQL with the extended query protocol (Parse /
    Bind / Execute), which accepts exactly one statement; text containing a second statement is a
    protocol error returned as `integrations.sql_multiple_statements`. The simple query protocol is
    never used, so `COMMIT; DELETE …` cannot be sent.
  - Account selection precedes SQL parsing. Dynamic preparation parses the routed arguments
    before guardrail review. Invalid or unsafe reads cannot prompt, acquire a connection or run.
    The native transport parses again and checks the active agent grant, account, signed
    settings and enabled scope before issuing the statement. Its outer timeout covers the
    configured 300-second maximum and 20 seconds of transport overhead.
  - **Parsed before it is sent.** The SQL is parsed with the real PostgreSQL parser (libpg_query
    compiled to WebAssembly, pinned in the lockfile) into a parse tree; a text that does not parse
    is refused (`integrations.sql_unparsable`).
  - **`query`** accepts only a tree that is one `SELECT`, `VALUES`, `SHOW` or `EXPLAIN` (without
    `ANALYZE` of a non-`SELECT`) with no data-modifying CTE (`WITH … AS (INSERT|UPDATE|DELETE|MERGE
…)`), no `SELECT … INTO`, no `FOR UPDATE`/`FOR SHARE` locking clause, and no `COPY` of any form
    (`integrations.sql_not_read_only`). It runs on a session with `default_transaction_read_only =
on`, inside `BEGIN READ ONLY`, with `statement_timeout` (default 30 s, 1–300 s per account) and
    returns at most 1 000 rows / 1 MiB and says whether more rows exist. A function with side effects
    called from a `SELECT` still meets the server's read-only transaction, which refuses writes;
    the guide recommends connecting with a role that has only `SELECT` grants, and the drawer shows
    whether the connected role can write (`has_table_privilege` probe at connect).
  - **`execute`** derives its classes from the parse tree: `write` always; `delete` added for any
    DDL (`CREATE`/`ALTER`/`DROP`/`TRUNCATE`/`GRANT`/`REVOKE`), `DELETE`, a `DELETE` or `TRUNCATE`
    inside a CTE, `DO` blocks, `CALL`, `COPY … PROGRAM`/`FROM PROGRAM`, and any statement the
    classifier cannot place. It runs in its own transaction and is never auto-approved by "Always
    allow" when it carries `delete`.
    The connection string is parsed with Zod; meta-commands do not exist on the wire protocol. One
    pooled connection per account, closed after 5 min idle.
  - The strict inputs are an empty object for `list_schemas`, `{schema}` for `list_tables`,
    `{schema,table}` for `describe_table` and `{sql}` for the remaining tools. Metadata filters
    are bound values. `explain` accepts one inner statement, then checks the final plan statement
    as a read. A transaction command or streaming COPY cannot take over the transaction or wire.
    Catalogue risk raises still apply to the parsed classes. The bundled policy currently
    includes `delete` on all `execute` calls. L09 step 12 therefore requires a fresh decision
    even when the parsed statement alone would only require `write`.
  - R3243. PostgreSQL accounts stay local. Refuse requests to copy them or authorize
    a second grant before checking the host or issuing a challenge. A user can still
    disable host access and revoke existing grants. The mock follows this rule.
  - The secure URI uses `postgresql://` or `postgres://` with an explicit role and database.
    Only an `sslmode` matching the Core TLS decision may appear as a query option. A DNS
    answer cannot redirect the connection to loopback or a metadata service.
  - Results contain `columns`, ordered `rows` of text or null, the nullable command tag
    count `rowCount` and the exact number of remaining rows `omitted`. The byte cap covers
    the UTF-8 JSON object, including escaping, column names and counts.
  - R4072. Fetch rows in batches that start at 8 and double up to 512. One batch keeps at most
    32 MiB in memory and counts the rest of its rows. A read stops at the row or byte cap. If the
    server had more rows, return `more: true` with `rowCount` and `omitted` null, because the total
    is unknown. A write is always read to the end, so its effect and its counts are complete.
  - R4076. An error answer to COMMIT proves a rejection only when its severity is `ERROR` and its
    SQLSTATE is neither a connection exception (`08`) nor `40003`. Read the severity from the
    field `V`, because the server translates the field `S`. In every other case the outcome is
    unknown.
  - Authentication checks use a new session. Recheck account, signed settings and scope
    before sending SQL and before commit. Roll back reads and discard session state. Retire
    the connection after writes, cancellation or errors. Never automatically retry a write
    when the commit outcome is unknown. Report `run.outcome_unknown` when the
    connection drops during COMMIT. The user resolves this before a retry
    (R3246, L08 §4.1). A server rejection such as a deferred constraint violation
    or an explicit ROLLBACK response is a known failure. Keep an indeterminate
    completion or connection exception unknown (R4027). See [ADR 0147](../../adr/0147-postgres.md).
    PostgreSQL always runs at home (R3243, L24b §5.12). The signed destination and the TLS
    decision stay on this computer, so a host has nothing that could enforce them.
- **Identity.** Each connector's `identity.ts` calls the vendor's "who am I" endpoint (Google
  userinfo, Discord `/users/@me` for the bot, WhatsApp phone-number metadata, Postgres
  `current_user` + host + database as `external_id`, Trello `/members/me`, Dropbox
  `users/get_current_account`, Zoom `/users/me`, Shopify `shop { id name }`, Vercel `/v2/user` and
  team, Bitbucket `/user`).
- **Revocation** follows the row's column in §5.2.
- **Chat bridges** (kind B: Telegram, Discord, WhatsApp) are accounts whose inbound messages L18
  turns into conversations with exactly one bound agent (`integrations.bridge_single_agent`,
  L18 §5.14). Only senders the user paired with a one-time code may talk to the agent; others are
  never a turn or a trigger and are counted as dropped. **Group context** (L18 §5.14 owns the rule):
  Discord reads the channel's recent history through its REST API; the Telegram and WhatsApp APIs
  have no history read, so their bridges keep a per-chat buffer of the updates they received (the
  last 20 messages or 8,000 characters, at most 24 h, deleted with the account), in which unpaired
  participants' messages are untrusted context only. A Telegram bot receives other members' group
  messages only with its privacy mode off; the drawer says so when a group is paired. Inbound paths: Telegram long polling; Discord Gateway WebSocket (one
  connection per bot, resumed with its session id and sequence after a drop; no public endpoint);
  WhatsApp webhook through a reachable address (L18 §5.7.2) — without one the bridge is
  outbound-only and the drawer says why. `bridgeUpdates(accountId)` (§3.5) serves all three.

### 5.13 Event access per integration (R69)

A Notion REST probe must show the same workspace via the current bot
and a successful page read before recording `read_content`. A workspace
with no visible pages proves no content scope. The forge probes preserve
the configured HTTPS origin and only report permissions returned by the
provider. A missing verified adapter cannot authorize a secondary token.

L18 §5.7 owns event delivery: sources, webhook and poll paths, cursors, dedup keys, latency and
taint. This document supplies, per integration, the credential the intake uses and the facts the
m5-verify record must hold.

- **API credential.** An account connected through a vendor MCP sign-in may not be usable against
  the vendor's REST API. `integrations.setApiCredential` stores an optional second credential on the
  same account (`api_secret_ref`) through a Secure Form. Before saving, its identity probe must
  return the account's `external_id` (else `integrations.api_credential_wrong_account`). Linear,
  Sentry and Stripe accounts have no vendor id to compare, so one read decides (R4241). The
  reported permissions go to `api_scopes`. It is used only by L13 page reads (R1191), L18 intake and L17 sync
  (`api-credential` in L18's credential order), never exposed as tools, never sent to hosts except
  as an autonomous-host `copy` (§5.11). Disconnect deletes it with the account.
- **On a host that runs on its own (R5132).** The trigger of an installed automation whose source
  reads its events with this credential takes it along, and nothing else of the account: no sign-in,
  and no agent there gets it. It needs the "Allow on hosts" of the account, which is therefore also
  offered for an account whose sign-in can never be copied (a browser sign-in with a refresh token).
  The switch then says that only the API key goes. It has a `copy` record of its own, since it ends
  at another place of the vendor: replacing the key, or the last trigger that reads the account
  leaving the host, makes that record `revoke_owed` and leaves the one of the sign-in alone.
- **Guides.** Each source's guide names the **read-only** permissions events need and, separately,
  the write permissions that L17 two-way sync and Koda-registered webhooks need; enabling either
  feature when `api_scopes` lacks one fails with `integrations.scope_missing` naming it (L17 §11).
- **m5-verify record per source** (`docs/research/integrations/<id>.md`): whether the vendor API
  accepts the MCP access token; the webhook signature header, algorithm and a test vector; the
  vendor's retry window and event retention; the cursor field; rate limits; how many hooks the
  vendor accepts per resource and receiver (L18 §5.16 registers one per receiver, so a desktop and a
  host watching the same resource need two, R82); for Linear and Jira, whether a comment can be
  created with a client-supplied `id` (Linear) or with comment properties (Jira), which L17
  §5.10.5's idempotent comment push uses. The weekly job (§5.2) re-checks the probe-able parts.
- **Per integration:**

  | Integration                           | Credential the intake uses                                                                                                               | Delivery paths (L18 §5.7.2)                                                                                                                                                | Cursor / dedup key (L18 §5.7.3)                                        |
  | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
  | GitHub, GitLab, Bitbucket             | the native account                                                                                                                       | poll (L20 `EventSource`); repository webhook                                                                                                                               | per L20; Bitbucket: `updated_on` / `<repo>:<entity>:<id>:<updated_on>` |
  | Linear, Jira, Sentry, Notion, ClickUp | the API credential; the MCP token is never sent to the API (R4240)                                                                       | poll; webhook (L18 presets)                                                                                                                                                | L18 §5.7.1                                                             |
  | Slack                                 | the `xoxp-` user token (manifest adds the history scopes and, with a reachable address, `event_subscriptions` with the subscription URL) | poll `conversations.history`; Events API webhook                                                                                                                           | L18 §5.7.1                                                             |
  | Stripe                                | the restricted key (the guide adds `Events: read`)                                                                                       | poll `/v1/events`; webhook endpoint with `Stripe-Signature`                                                                                                                | event id                                                               |
  | Gmail                                 | the Google grant                                                                                                                         | poll `history.list`; Pub/Sub push (the BYO guide includes creating the topic and granting Gmail publish rights)                                                            | `historyId` / message id                                               |
  | Google Calendar                       | the Google grant                                                                                                                         | poll `events.list` with `syncToken`; `events.watch` channel to a reachable address                                                                                         | `syncToken` / `<event id>:<updated>`                                   |
  | Google Drive                          | the Google grant                                                                                                                         | poll `changes.list` with the page token; `changes.watch` channel                                                                                                           | page token / `<file id>:<version>`                                     |
  | YouTube                               | the Google grant or key                                                                                                                  | poll the channel's uploads playlist                                                                                                                                        | newest `publishedAt` / video id                                        |
  | Discord                               | the bot token                                                                                                                            | Gateway (a stream path, L18 §11 request)                                                                                                                                   | Gateway sequence / message id                                          |
  | WhatsApp                              | the system-user token; signatures with the app secret                                                                                    | webhook only (vendor)                                                                                                                                                      | message id (`wamid`)                                                   |
  | Postgres                              | the connection string                                                                                                                    | `LISTEN` on channels the user names (a stream path); while disconnected notifications are lost (Postgres keeps none), so the trigger also offers the L18 precheck schedule | `<channel>:<sha256(payload)>:<backend pid>:<receipt seq>`              |
  | Trello                                | the token                                                                                                                                | poll board actions `since` the last action id; webhook (signature with the key's secret: BYO key only)                                                                     | action id                                                              |
  | Dropbox                               | the Dropbox grant                                                                                                                        | `list_folder/longpoll` + `list_folder/continue` (no address needed); webhook (BYO app only, it needs the app secret)                                                       | folder cursor / `<path_lower>:<rev>`                                   |
  | Zoom                                  | the Zoom grant or S2S credentials                                                                                                        | poll recordings and meetings by date; app webhook with the secret token and its URL-validation challenge                                                                   | `<meeting uuid>:<event>`                                               |
  | Shopify                               | the Admin token; signatures with the app's API secret                                                                                    | poll `updated_at` queries; `webhookSubscriptionCreate` to a reachable address                                                                                              | webhook event id / `<gid>:<updated_at>`                                |
  | Vercel                                | the access token                                                                                                                         | poll deployments `since`; account webhook                                                                                                                                  | deployment id + state                                                  |
  | Others (L18 §5.7.1 second table)      | as L18 states                                                                                                                            | as L18 states                                                                                                                                                              | as L18 states                                                          |

  Every vendor field in this table is gated by m5-verify. Figma, Docker, MongoDB and Redis use the
  L18 precheck schedule (no vendor event mechanism reachable by Koda); Webhooks is the trigger
  itself.

### 5.14 What a person does from a card (ADR 0206)

A card of a service (L08 §9.4) offers actions on its items, such as answering a mail or closing an
issue. `integrations.act` does one:

- **The client says which button, and nothing else.** It sends the message, the block, the `ref` of
  the item, the action, and the words of an answer, a comment or a note. The Core reads the item
  from the stored card and makes the tool and its arguments itself (`core/integrations/cards`), so a
  client cannot name another item, account or tool. What an action needs beside the id, such as the
  calendar of an event, is in `data` of the item and is only for the Core.
- **The click is the permission.** It is the person who asks, with their own account, so no approval
  of the agent's kind follows and the access of the agent does not count: a card of an agent that
  may only read can still offer an answer. What sends, deletes, publishes or cannot be taken back is
  confirmed in the UI first (`SERVICE_CONFIRMED_ACTIONS`).
- **The switches of the integration count.** An action is offered only when its tool can run with the
  account of the card: the permission (§5.5) is on, the account is connected and not expired, its
  sign-in covers the permission, a definition of an MCP server is the reviewed one (L15 §5.5), and
  the arguments fit the schema that the service has now. The same is checked again at the click, so a
  permission that was turned off in between stops it. The kill switch stops it too.
- **What follows.** The call is a row of the activity (§5.9), with no agent. When it went well, the
  item gets `done` with the action and the time, and what the answer added, such as the link that was
  shared. After a failure the card stays as it was. Two clicks on one item at once are one action
  (`db.conflict`).
- **The agent hears of it.** The turn context of the next run (L07 §5.1.1) lists what the person did
  on the cards since the last run started, once, as untrusted content, because the titles are the
  service's.

A paired device with the scope `chat` can do the same. A history that was copied or imported has no
actions.

## 6. Failure and recovery

| Failure                                                          | User sees                                                                                                                                                                                                                                                   | Retry                                                                       |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Denied in the browser                                            | "denied", with "Try again" (`mcp.oauth_denied`)                                                                                                                                                                                                             | user restarts                                                               |
| Nobody comes back from the browser for 10 min                    | the sign-in took too long (`mcp.oauth_timed_out`)                                                                                                                                                                                                           | user restarts                                                               |
| Registration, sign-in page or exchange fails                     | the step and the reason, L15 §5.8 (`mcp.oauth_registration_failed`, `mcp.oauth_refused`, `mcp.oauth_exchange_failed`)                                                                                                                                       | user restarts; the reason names what to correct in an app of the user's own |
| Identity or tool list fails after the sign-in                    | the account is there with a warning, and the dialog says that Koda could not check it yet (`integrations.connected_unchecked`, §5.8)                                                                                                                        | every 10 min, or "Check connection"                                         |
| The network drops while a device code waits                      | nothing: Koda asks less often and goes on until the code or the flow ends                                                                                                                                                                                   | automatic                                                                   |
| Device code expired                                              | "Code expired" + "Get a new code"                                                                                                                                                                                                                           | user                                                                        |
| SQL with two statements, unparsable, or not read-only on `query` | tool error `integrations.sql_multiple_statements` / `integrations.sql_unparsable` / `integrations.sql_not_read_only` naming the offending node; nothing sent to the server                                                                                  | model rewrites the call                                                     |
| Host grant not pushed (link down after the token exchange)       | account drawer "Waiting to reach <host>"                                                                                                                                                                                                                    | pushed at the next link (owed)                                              |
| Host vault re-keyed or lost                                      | inbox "Authorize <account> for <host> again" (`needs_reauthorize`)                                                                                                                                                                                          | user runs `authorizeHost`                                                   |
| Same account added twice                                         | the flow completes on the existing account (new credential adopted as a reconnect, nothing revoked); notice `integrations.account_exists` naming the handle                                                                                                 | —                                                                           |
| Reconnect signed in as someone else                              | `integrations.account_mismatch`                                                                                                                                                                                                                             | user retries with the right account                                         |
| Refresh fails                                                    | account `expired`, row "Reconnect", side panel line, inbox item; runs needing it are `waiting_input` (§5.6)                                                                                                                                                 | after reconnect                                                             |
| Entry failed verification at release                             | listed with `verification: 'failed'`; connect shows the warning of §5.2 first, then proceeds on the row's next verified path or the user's choice                                                                                                           | next release                                                                |
| Vendor changed auth after release                                | discovery, registration or token exchange no longer matches the entry's path (e.g. DCR/CIMD gone, PRM missing, endpoint 404): account `error` with `vendor_auth_changed`; the connect dialog offers "Add as MCP server" (L15 user-added server, BYO client) | next release with a corrected entry                                         |
| Vendor MCP down                                                  | account stays `connected`; tool calls fail with `mcp.*`; row shows nothing until 3 consecutive failures, then `error` (`unreachable`, §4.1, no inbox item)                                                                                                  | automatic recovery on the next success                                      |
| Revocation fails on disconnect                                   | account removed anyway; failed activity and a surviving `inbox.revoke_failed` with manual guidance                                                                                                                                                          | —                                                                           |
| Second agent on a bridge account                                 | `integrations.bridge_single_agent`; the error names a second bot account as the way (the bridge talks to one agent per bot, L18 §5.14)                                                                                                                      | —                                                                           |
| Vault unreadable (L03)                                           | every account `error` with `secrets_unreadable`; recovery flow is L03's                                                                                                                                                                                     | —                                                                           |
| API credential for another account                               | `integrations.api_credential_wrong_account`; nothing stored                                                                                                                                                                                                 | user pastes the right one                                                   |
| Native connector asked to call another host                      | tool fails `integrations.host_not_allowed`; activity row `failure`                                                                                                                                                                                          | —                                                                           |
| WhatsApp message outside the 24 h window                         | tool returns `integrations.whatsapp_template_required` with the approved templates                                                                                                                                                                          | the agent or user picks a template                                          |
| Discord Gateway drop                                             | resumed with session id and sequence; after 5 failed resumes a fresh identify, missed messages fetched from the channel history since the last seen id                                                                                                      | automatic                                                                   |
| Postgres connection lost during `LISTEN`                         | reconnects with backoff; notifications sent meanwhile are lost (stated on the trigger)                                                                                                                                                                      | automatic                                                                   |
| Host grant refused by the vendor (no second grant)               | `integrations.host_grant_unsupported`; the dialog offers the copy option with its risk text                                                                                                                                                                 | user                                                                        |
| Revoking a host grant while the host is offline                  | vendor-side revocation runs at once (§5.11); only the host's vault delete is owed (`hostlink.vault.delete`, L24b), done at the next link or by forget (L24b §5.23); listed in the wipe result                                                               | automatic                                                                   |
| Disconnect with a `manual` or `copy` host grant                  | account removed; one `revoke_owed` row remains in "Hosts owed" with the vendor's revoke link (a `copy`: its rotation link) until `confirmHostGrantRevoked`                                                                                                  | user                                                                        |
| Vendor credential lacks a permission a feature needs             | `integrations.scope_missing` naming the missing scope (§5.13); the drawer links the integration's permission guide                                                                                                                                          | user grants it, then retries                                                |
| No connected account for the requested integration               | `integrations.not_connected` (L13 browse, L17 import); the caller offers to connect one                                                                                                                                                                     | —                                                                           |
| Feature needs the REST API credential and none is stored         | `integrations.api_credential_required` (L17 auto-import, L18 event triggers, §5.13); the drawer opens the API credential form                                                                                                                               | —                                                                           |

## 7. Security

| Threat                                                             | Control                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Shipping secrets in an open-source binary                          | only public client ids ship; BYO secrets go to the vault                                                                                                                                                                                                                                                                                                                                                                                         |
| Token theft through the renderer                                   | tokens never cross the contract; views carry no credential fields                                                                                                                                                                                                                                                                                                                                                                                |
| Cross-account misuse by a prompt-injected agent                    | separate client instances; `koda_account` takes only `acc_` ids of accounts the agent may use; L09 asks on non-read calls when `askFirst`                                                                                                                                                                                                                                                                                                        |
| Vendor-controlled handles steering the model                       | account labels are sanitised and wrapped as untrusted; routing uses ids (§5.4)                                                                                                                                                                                                                                                                                                                                                                   |
| Token copied by a compromised remote host                          | only short-lived access tokens travel to host runs, in memory; non-expiring tokens only with the per-account local-only "Allow on hosts" and its risk text; refresh tokens never leave the desktop (§5.11)                                                                                                                                                                                                                                       |
| Using a token outside its audience                                 | MCP grants are resource-bound (L15); native tokens go only to their API host; git push credentials only through `getForgeCredential` with the host check (L20)                                                                                                                                                                                                                                                                                   |
| Impersonating Koda's client id                                     | PKCE + fixed loopback redirects; consent screen shows the redirect is local                                                                                                                                                                                                                                                                                                                                                                      |
| Takeover of the CIMD document                                      | project-owned domain under an organisation, CODEOWNERS and branch protection, CI test allowing only loopback redirects (§5.3)                                                                                                                                                                                                                                                                                                                    |
| Vendor tool drift after connect                                    | auto-accept only for changes that add no risk class; new tools reviewed (§5.5, L15 §5.6)                                                                                                                                                                                                                                                                                                                                                         |
| Live access left after "Delete all data"                           | `revokeAll()` runs before deletion; non-revocable tokens are listed with manual links (§5.7)                                                                                                                                                                                                                                                                                                                                                     |
| Remote device widening access                                      | widening commands are `local-only` (§3.2)                                                                                                                                                                                                                                                                                                                                                                                                        |
| Chat bridge strangers (Telegram, Discord, WhatsApp)                | paired sender ids only; unpaired messages are never a turn or a trigger, are counted as dropped, and appear only as untrusted group context (Discord REST history; the short buffer for Telegram and WhatsApp, §5.12)                                                                                                                                                                                                                            |
| Native connector reaching unintended hosts                         | per-entry `apiHosts` allow-list, redirects to other hosts refused (§5.12)                                                                                                                                                                                                                                                                                                                                                                        |
| Agent running destructive SQL                                      | one statement per call (extended protocol), parsed with the PostgreSQL parser; `query` accepts only read-only trees on a read-only session; `execute` only with the write scope, classed from the parse tree (`delete` for DDL, deletes, `DO`, `CALL`, `COPY … PROGRAM` and anything unclassifiable), never "Always allow" (§5.12)                                                                                                               |
| Leak through link previews on a tainted send                       | send tools set the catalogue's `suppressPreview` argument whenever the session is tainted (§2.1, L09 §5.2 step 10a)                                                                                                                                                                                                                                                                                                                              |
| Postgres credentials over the network in clear                     | TLS `verify-full` by default; weaker modes are a per-account opt-in with the risk named                                                                                                                                                                                                                                                                                                                                                          |
| Autonomous host holding integration credentials                    | separate OAuth grants recorded on the desktop (owed push, revocation at the vendor with the initial refresh token even when the host is gone, manual link where the vendor cannot revoke the family) instead of copies of the desktop's refresh tokens; copies only for non-rotating credentials with "Allow on hosts"; scoped per automation in the host vault; the host deletes its vault after the orphan time (§5.11, L24b §5.33.3, §5.33.8) |
| Webhook bodies from vendors                                        | signatures verified by L18 with the secret this account stores; parsed with Zod                                                                                                                                                                                                                                                                                                                                                                  |
| Slack manifest over-scoping                                        | the manifest requests only the scopes of the catalogue entry; the guide shows them                                                                                                                                                                                                                                                                                                                                                               |
| Malicious avatars / remote content                                 | avatars proxied once into blobs; no remote URL rendered                                                                                                                                                                                                                                                                                                                                                                                          |
| Vendor-supplied URL opened by the OS (`file:`, a protocol handler) | device-flow `verification_uri`, authorization URLs and drawer action links must pass the L03 §5.12 external-URL allow-list; main re-checks (§5.1)                                                                                                                                                                                                                                                                                                |

## 8. Performance

- `integrations.list` is one query joining accounts and agent links: ≤ 20 ms for 100 entries and
  200 accounts. Catalogue parsed once at boot (≤ 5 ms). Measure the first complete
  construction at the call from the composed Core in a fresh process. Repeated list
  calls must reuse it. Record isolated cold validation separately (R2256).
  Aggregate links and host grants independently and read scope overrides in the same
  snapshot, including integrations with no accounts. Use catalogue defaults when no
  override exists. Project only public fields and credential presence. Displayed links
  do not authorize dispatch. Measure first use separately from repeated reads (R1580).
- Identity probes and refreshes run off the request path; the UI updates from the change feed.
- No polling for idle integrations except the 6-hourly probe, staggered by account id.

## 9. UI mapping

| UI                                                                    | Source                                                                                                                                                               |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `services.integrations.list()`                                        | `integrations.list`                                                                                                                                                  |
| `Integration.status` / `account` / `agentIds` / `connectedAt`         | derived in the Core exactly as `features/integrations/lib/accounts.ts#summarize` (worst status; default "name · handle"; union; earliest)                            |
| `IntegrationAccount.avatarUrl`                                        | the stored avatar blob: `koda-blob:` URL on the desktop; on paired devices the blob travels over `/rpc` (`blobs.read`, L14) and the L30 resolver makes an object URL |
| `IntegrationActivity.agentId`                                         | optional (`agentId?: ID`): null for user, system and L13 sync rows                                                                                                   |
| `useIntegrations.connect(id, mode)`                                   | `startConnect` + `connectFlow` stream (replaces `nextAccount` simulation)                                                                                            |
| `disconnect`, `disconnectAccount`, `setDefaultAccount`, `grantAgents` | the matching commands                                                                                                                                                |
| `setAgentAccess`, `setAskFirst`, `access` map                         | `setAgentAccess`; the map comes from `get().grants` (replaces `buildAccess`)                                                                                         |
| `toggleScope`                                                         | `setScopeEnabled`                                                                                                                                                    |
| Activity section                                                      | `integrations.listActivity` (5 newest)                                                                                                                               |
| Side panel "needs attention"                                          | accounts with status ≠ `connected`                                                                                                                                   |
| Settings → Git account picker                                         | accounts of `github`/`gitlab` (L20)                                                                                                                                  |

The catalogue and agent editor share the same cached catalogue and paged server inventory.
A missing capability is distinct from an empty result. Git profile joins retain fixture
account aliases only on the web target. Commands always address the original Core account.

The renderer submits named secret fields from uncontrolled password inputs to the bound
Secure Form. It clears the inputs immediately and sends only the form ID to the next
command. Method names and public options come from Core descriptors. An unsupported
required field blocks the method. Device and guide links must use HTTPS without URL credentials.
A completion event identifies the actual account, including a duplicate identity. Closing
the dialog cancels an incomplete flow, including a late start response.

The renderer keeps account IDs for knowledge browsing, shows the matching account name
when known, and links to a supported catalogue entry for sign-in. A missing source or a
later delivery keeps the unavailable state. The webhooks action opens the existing new
automation editor. Webhook counts and trigger selection await L18's M7 implementation.
Unavailable entries offer the MCP route.
The Hosts action also reaches outstanding manual revocations when the last account has
been removed. An acknowledgement requires an explicit user action.

**PostgreSQL in the connection dialog (R3820–R3821).** Start new, additional and
replacement connections with `verify-full`, including loopback. Offer a query timeout
of 1–300 whole seconds. Use the account's recorded timeout on reconnect or 30 seconds
when absent. The connection string uses the same private form as other credentials.
The renderer never parses the URI, fills a target from it or copies it into a draft.

For `require` explain that the server certificate is not verified. For `disable`
explain that credentials and queries can travel in clear text. Collect the host and
port separately. Require the user to confirm the mode and that destination before
submitting. A change to the credential, destination, timeout or TLS mode invalidates
consent. A new attempt, another account or a closed form requires new consent.
Core alone compares the public acknowledgement with the private destination.
Show the returned TLS mode, timeout and role write capability on completion and
in account details. Distinguish unknown from a negative probe. A positive probe
grants no additional permissions. PostgreSQL connections run on this computer.
Until a remote host can enforce the signed TLS decision, disable copying this
credential to a host while keeping existing grant revocation available.

**Native and mixed methods (R3822).** Use the available methods returned for this
operation and account. Keep native alternatives visible alongside MCP methods.
Offer an MCP sign-in only for the regions where the vendor runs a server: a region without one has
`mcp: false` in the view, and only the native method lists it. Preserve the existing region and the
Shopify store on reconnect. Prefer the account's current method when still
available. Show an actual failure reason when present and reserve the expired
sign-in warning for expired accounts. Leave unavailable methods out as in §5.1 (R5820)
and leave later connectors gated.

**Batched tool review (R1540).** The inbox link `?review=<integration id>` opens
one review dialog for the integration's account-owned servers after inventory paging.
Match exact account ids and verify ownership again on details. Include pending tools
even when the server reports no attention. Separate account health from tool state.
Each decision uses the displayed server's tools hash. Missing accounts never fall
back to another identity or a new connection. Preserve focused account links.

UI changes required:

1. `Integration.auth` becomes `'oauth' | 'api-key' | 'local' | 'byo'`; the connect step shows a
   method choice when more than one is available, a device-code panel (user code with copy,
   "Open <host>"), a BYO form (client id, optional secret, the steps of §5.1.1, guide link), and a
   base-URL field for GitHub Enterprise and GitLab self-managed, which stays closed until the person
   says that they use a server of their own.
2. `IntegrationActivity.action` becomes `{ key, params }`, translated by the renderer.
3. Success step: name and handle fields when identity is `ask`.
4. Entries with `multiAccount: false` hide "Add account".
5. Every mock entry is a real entry. Entries not yet delivered show "Coming in a later update" with
   "Add MCP server"; an entry with `verification: 'failed'` shows the notice before connect; the
   Webhooks card (`kind: 'link'`) opens the automation trigger editor and shows the trigger count.
6. Account drawer: "API key for events" row (`setApiCredential`, §5.13) with the guide link;
   "Hosts" row listing `integration_host_grants` with Revoke (`revokeHostGrant`) and, for a
   `revoke_owed` row with a manual link, "I revoked it" (`confirmHostGrantRevoked`); tools not
   covered by any permission are listed as such (§5.5); the region picker for Intercom and
   Datadog; the Postgres TLS opt-in with its risk text.
7. "Request it" opens the project's GitHub issue form in the browser (no RPC).
8. `IntegrationActivity.agentId` becomes optional (`agentId?: ID`).
9. Connect success step lists the tools approved with the connect (MCP entries); the GitHub
   connect and disconnect steps show the revocation notice (§5.2).
10. An account in `error` with `vendor_auth_changed` shows "Add as MCP server" as its action.
11. Accounts with a non-expiring credential show an "Allow on hosts" switch with
    the `integrations.host_token_risk` text (`setAllowOnHosts`, §5.11); hidden on paired devices.

## 10. Acceptance criteria

A composed native read (R1880) connects two GitHub identities through secure forms. The
scripted model either selects the non-default account from its schema or omits the selector
to use the default. A read grant excludes writes even with the write scope enabled. A tool
override cannot erase a declared write class (L08 AC 18). Only the selected account
may supply the repository list, and neither credential may enter the model request. After
unlinking that account or replacing the grant while the model is answering, the old
selector must fail before any vendor request, even when the default account remains usable.

Each criterion carries where it runs (L28): `linux-ci`, `macos-ci`, `windows-ci`, `network`
(scheduled job against live vendors) or `manual`.

1. The bundled catalogue validates against the Zod schema; every id in
   `src/renderer/src/mocks/integrations.ts` appears as a catalogue entry with a non-empty `auth`
   list (or `kind: 'link'`) and a `delivery` milestone, and `integrations.list` returns every entry;
   each entry's methods follow the R64 order (a test checks the order of `auth` types); every
   `m5-verify` entry that ships has an `evidence` file. `linux-ci`
2. `integrations.list` returns summaries equal to `lib/accounts.ts#summarize` for the same accounts
   (shared fixture test). `linux-ci`
3. Adding a second account with the same `external_id` completes on the existing account: the
   flow returns that `accountId`, the new credential replaces the old one, the notice
   `integrations.account_exists` is shown, no second row exists, and the fake AS records no
   revocation. `linux-ci`
4. Reconnect with a different identity fails with `integrations.account_mismatch`; the account keeps
   its id, default flag and agent links on success. `linux-ci`
5. Removing the default account promotes the oldest `connected` account; the partial unique index
   rejects two defaults. `linux-ci`
6. With two usable accounts, the agent's tool schema contains a `koda_account` enum of exactly those
   `acc_` ids, the description carries sanitised labels (a handle containing a newline and
   instruction text arrives stripped), and the server never receives `koda_account`. `linux-ci`
7. An agent not linked to account B cannot route a call to B even if it names B
   (`guardrail.denied`). `linux-ci`
8. Setting access `off` removes the agent from every account; selecting `read` for an unlinked agent
   links it to the default account. `linux-ci`
9. Disabling a scope removes its tools from the next model step for all agents; enabling a scope that
   needs a missing OAuth scope marks the account `expired` with `missing_scope`. `linux-ci`
10. GitHub device flow against a fake server: polling respects `interval` and `slow_down`; the
    token lands in the vault and the account identity comes from `/user`. `linux-ci`
11. `gh` reuse: the token is never written to the database or vault (DB and vault scan after
    connect). `linux-ci`
12. Disconnect calls the revocation endpoint where the table says so, deletes the secret, and keeps
    a Git profile's reference with its warning state. `linux-ci`
13. Activity rows are written `pending` then `success`/`failure` for each routed call, contain no
    argument values marked secret, and are pruned to 500 per account. `linux-ci`
14. The catalogue verification job (weekly and before each release, network) fetches each
    `m5-verify` endpoint's PRM/AS metadata or probe and asserts the documented auth path; a failing
    entry opens an issue, and the release catalogue switches its default to the next verified path
    or marks it `verification: 'failed'`; it stays listed. The switch is a file for review, and a person
    takes it over (`docs/release.md`). The archives of npm and PyPI servers are downloaded and hashed
    too. `network`
15. Widening commands (`setAgentAccess` to `write`, `setScopeEnabled(true)`) with a `device:`
    principal fail with `rpc.forbidden` (`reason: 'local_only'`); narrowing ones succeed. `linux-ci`
16. A connect of an MCP entry approves the previewed tool list; a later vendor description change
    that adds no risk class is auto-accepted and logged; a new tool stays hidden and two such
    changes on one day produce one inbox item. A vendor tool that matches no catalogue scope pattern
    is in no agent's tool list, even with `write`, and the drawer lists it as "not covered by a
    permission". `linux-ci`
17. A fake vendor that drops DCR after connect turns the account `error` with
    `vendor_auth_changed`, and the dialog offers "Add as MCP server". `linux-ci`
18. `getForgeCredential` returns the token for the account's forge host and `null` for any other
    host. `linux-ci`
19. `revokeAll()` calls every revocation endpoint once and returns the failures; no row is deleted
    by it. `linux-ci`
20. A CI test fails when `site/oauth/client.json` contains a non-loopback redirect URI or a
    `client_id` different from `KODA_CIMD_URL`. `linux-ci`
21. Every `integration.*` event carries `actor`; `integration.account_expired`,
    `integration.account_error` and `integration.host_grant_changed` are persisted, the others are
    not. `linux-ci`
22. `integration_grants` rows are written with a valid `mac`; a row edited in the database to
    `access = 'write'`, `ask_first = 0` with `mac = 'unsigned'` boots as `off`/`ask_first = 1`,
    signed, with a `row_mac.invalid` audit row (never signed as found); an older valid row copied back
    over a narrower one is reset as replayed; widening while the vault is locked fails
    `vault.locked`; turning `ask_first` on while locked succeeds as a `guardrail_narrowings` row
    that applies at once and is merged into the signed row at unlock (R74, core5#1). `linux-ci`
23. `startConnect` with a token in `input` instead of a `secretFormId` fails validation; disconnect
    leaves no vault entry owned by the account (`secrets.deleteOwned`). `linux-ci`
24. A run calling a tool through an `expired` account enters `waiting_input` with a sign-in
    request, not a hold. `linux-ci`
25. A remote-core run bundle for an agent with GitHub `write` routes GitHub tools `via: 'home'` and
    contains no GitHub credential ref while the account's "Allow on hosts" is off; with it on (set from
    `local-desktop`; a `device:` principal gets `rpc.forbidden`), the token ref is present and its
    value reaches the host only through `hostlink.runs.credentials`. A GitLab account's refresh
    token never appears in any `hostlink.*` payload; its access token does. `linux-ci` (M10)
26. A device calling `setAccountAgents` that adds an agent gets `rpc.forbidden` (`local_only`);
    one that only removes an agent succeeds. `linux-ci`
27. A native connector fixture (fake Trello, Dropbox and Google servers): connect through each
    method of the row, identity sets `external_id`, a read tool returns Zod-validated trimmed fields,
    a write tool carries its catalogue classes, a redirect to another host fails with
    `integrations.host_not_allowed`, and disconnect calls the row's revocation. `linux-ci`
28. Postgres against a test database: `query` refuses before sending anything `INSERT …`,
    `COMMIT; DELETE FROM t`, `SET TRANSACTION READ WRITE; DELETE FROM t`, `WITH x AS (DELETE FROM t
RETURNING *) SELECT * FROM x`, `COPY t TO PROGRAM 'id'`, `SELECT … FOR UPDATE` and an unparsable
    text (each with its code; the table is unchanged and the server log shows no statement);
    `SELECT f()` where `f` writes fails with the server's read-only error; `statement_timeout` stops
    a `pg_sleep(60)`; `execute` is absent until the write scope is on, and `DROP TABLE`,
    `WITH x AS (DELETE …) SELECT 1`, `DO $$ … $$` and `CALL p()` through it are classed `delete`;
    with TLS `verify-full` a self-signed server is refused until the per-account opt-in. `linux-ci`
29. `setApiCredential` with a token whose identity differs fails with
    `integrations.api_credential_wrong_account`; a valid one sets `api_scopes`; the token never
    appears in tool lists or run bundles. `linux-ci`
30. A remote-MCP integration's access token (≤ 2 h) is in `hostlink.runs.credentials` for a host run
    and its refresh token is in no `hostlink.*` payload; a local-MCP integration tool on a host run
    goes through `home.mcp.call`. `linux-ci` (M10)
31. `authorizeHost` against a fake AS that rotates refresh tokens creates a second grant, recorded
    in `integration_host_grants` with `revoke_secret_ref`, whose refresh token reaches the host only
    in `hostlink.vault.put`; dropping the link before the put's ack leaves it `push_owed` and it is
    pushed once at the next link; refreshing on the desktop and on the host afterwards both succeed;
    disconnect revokes both at the fake AS with the host unreachable; a host reporting
    `host_key_mismatch` moves the row to `needs_reauthorize` and nothing is re-pushed; a vendor
    marked `manual` shows the revoke link and stays `revoke_owed` until confirmed. Disconnecting an
    account with an offline host and a `manual` vendor removes the account row and leaves exactly
    one `revoke_owed` row (`account_id` null, `account_label` set) with the revoke link;
    `confirmHostGrantRevoked` deletes it; an `endpoint` grant's row is gone after the disconnect.
    Disconnecting an account with an `active` `copy` grant leaves one `revoke_owed` row (`account_id`
    null) with the vendor's rotation link until `confirmHostGrantRevoked`.
    `revokeHostGrant` revokes one grant and leaves the account's other host grants. `linux-ci` (M10)
32. Discord bridge against a fake Gateway: a paired sender's message reaches the bound agent, an
    unpaired one is dropped and counted, and after a forced disconnect the session resumes with the
    last sequence. WhatsApp bridge: a webhook body with a wrong `X-Hub-Signature-256` is rejected;
    a send outside the 24 h window returns `integrations.whatsapp_template_required`. `linux-ci`
33. `reply_in_place` (core4#4): with `ask_first = 1` and `reply_in_place = 1` a reply in the
    delivering thread by an `anyone` agent runs without an approval; with `reply_in_place = 0` it asks
    `grant_ask_first`; a device setting `replyInPlace: true` gets `rpc.forbidden` (`local_only`).
    `linux-ci`
34. `suppressPreview` (core4#12): a tainted session's Slack send through the fake Slack server carries
    `unfurl_links: false` and `unfurl_media: false`; an untainted one does not set them. `linux-ci`
35. Bridge group context (work5#6): against a fake Telegram Bot API, 25 group messages (some from
    unpaired members) then a paired sender's message give the turn only the last 20 as untrusted
    context and start no turn for the unpaired ones; a buffered message older than 24 h is gone;
    deleting the account deletes the buffer; pairing a group shows the privacy-mode notice.
    `linux-ci`
36. Scheme allow-list: a fake device-flow server whose `verification_uri` is `file:///tmp/x` (or
    `javascript:…`) ends the flow `failed` with `net.blocked_scheme`, and the fake main receives no
    `os.openExternal`; an `https:` URI is shown as "Open <host>". `linux-ci`
37. Account health: an idle token account is probed once per 6 h (fake clock) and on a 401; a known
    `expires_at` 6 days ahead sets `token_expiring` with one inbox item; GitHub
    `X-GitHub-SSO: required` sets `error`/`sso_required` and a later successful `checkAccount`
    returns it to `connected`; three consecutive transport failures set `error`/`unreachable` with
    no inbox item and the next successful call returns it to `connected`. `linux-ci`
38. Flow and account limits: a second `startConnect` for the same integration ends the first flow's
    stream `cancelled`; an 11th account of one integration fails with `integrations.limit_reached`.
    `linux-ci`
39. `setAllowOnHosts(true)` returns the `integrations.host_token_risk` text for confirmation before
    anything is stored, and no copy is pushed to an autonomous host before that confirmation.
    `linux-ci` (M10)
40. A Linear `comment.created` created by a run's `create_comment` tool call is reported to L18 with
    its `vendorItemId` (fake Linear server), so an automation that replies in the thread runs once
    (L18 §10). `linux-ci`
41. Only ways that work: for every app of the catalogue without Koda's own client, the dialog has no
    disabled option, the first is selected, and the reason of a closed one shows only when it is the
    account's own or none is left. `linux-ci`
42. One press: an app whose selected method asks for nothing starts one flow when pressed, also under
    StrictMode, and none from a link. "Connect another way" cancels it. `linux-ci`
43. What was copied: nothing is read before a page was opened. A token copied after that connects, and
    neither the renderer nor the answer has it. What the clipboard held before, a text already taken,
    another client and a watch of more than 30 minutes take nothing. `linux-ci`
44. A pasted value with the shape of its field connects, another one and a typed one do not.
    `linux-ci`
45. What an agent reads at a service becomes a card, and the person answers on it: the call of the
    Core goes to the item of the stored card, the item says that it was done, and the next turn of the
    agent names it once. Without words, for another item, action or block, nothing is called.
    `linux-ci`
46. Without the permission a card has no action. A permission turned off after the card was made, a
    refusal of the service and the kill switch stop the click and leave the card as it was. `linux-ci`
47. A Gmail search describes its first ten threads (subject, sender, address for an answer, time,
    unread). One that cannot be read keeps its id. `archive` takes a message or a thread. `linux-ci`
48. The connect dialog stays open while it waits for the browser: a click outside it changes nothing,
    and only its buttons, its cross or Escape end the sign-in. `linux-ci`
49. A failed browser sign-in names the step and the reason in both languages. A browser that never
    comes back ends as `mcp.oauth_timed_out`, and a refusal there as `mcp.oauth_denied`. `linux-ci`
50. After the vendor issued a grant, a failure of the identity call or of the tool list keeps it: the
    account is `error`/`unreachable`, no reader gets its credential, and a successful `checkAccount`
    takes the identity and the tools and connects it. A refused grant is revoked and erased. A failed
    reconnect leaves a `connected` account as it was. From the first known identity on, another one
    expires the account, and silence does not. `linux-ci`
51. An account whose name nobody types is connected after nine minutes with the name that it has, or
    the name of the integration. Cancelling revokes the grant. `linux-ci`
52. An OAuth account in `error`/`unreachable` is checked again after ten minutes. `linux-ci`
53. Device sign-in: a timeout, a 5xx or a 429 between two polls changes only the pace; the code ends
    with the flow when it lives longer; `access_denied`, `expired_token` and a refused client end
    with the code of their step; `repo,read:org` is two scopes. `linux-ci`
54. Browser without an app: for every entry whose first method is an `oauth-mcp` that the vendor opens
    to unregistered clients, `connectMethods` returns it first and available, and the dialog opens on
    "Browser sign-in" without a field to fill (Linear, Notion, Supabase, Hugging Face, Trello and
    Airtable in the dialog test). `linux-ci`
55. An app of one's own: every `byo-oauth` and every `device` without a client has steps, and the values
    to copy equal what the sign-in sends, in the spelling of `redirectHost`, with every permission that
    Koda can ask for. The dialog says that the person makes the app once, copies each value, opens the
    page, asks for the client ID, asks for a secret only where the vendor does, and starts the browser
    sign-in. A `localhost` redirect reaches the vendor and the listener answers it. `linux-ci`
56. No warning about what works: an available method has no reason, and a closed one is explained only
    when no other is left or when the account used it, with what is missing by name (`name` or `tool`).
    The hint that nobody has confirmed an entry appears only after a failed attempt. `linux-ci`
57. Supplied clients: a file of the build or of the data directory makes the browser sign-in of its
    vendors available without steps, the one of the data directory wins per vendor, a broken one is
    left aside without its content in the log, and the secret of a desktop app reaches the token
    endpoint from the vault and follows a new value of the file. `linux-ci`

## 11. Open contract additions

Everything below is in the code since the freeze of M11 (checked name by name on 31 December 2026). The
list stays as the record of where each part came from. What could not be verified against a vendor or a
real machine is in `docs/testing/verify-log.md`. A new request goes here until its owner has taken it.

Applied: L13 §11 (`microsoft` catalogue entry on Microsoft Graph, §5.2 and §5.12; the
`knowledgeReads` port calls L13 syncs with, §3.5 and §5.12 "Knowledge reads"); L18 §11 (the
Slack manifest's `event_subscriptions` with the subscription URL, and Gmail's Pub/Sub guide step,
in §5.2's Slack and Gmail rows and §5.13); L03 §11 (covered columns, defaults and the `unsigned`
marker, §2); L02 §11 (core3#8: `import.sanitize` resets `integration_grants.access`/`ask_first` and
`integration_accounts.allow_on_hosts` to 0 and drops `integration_host_grants` rows). The requests
this document made of L18 (sources and `stream` delivery in L18 §5.7.1–§5.7.2, bridges in §5.14)
and L20 (Bitbucket forge, L20 §5.7) are satisfied there. Partly declined (edge3#17): host access
tokens live ≤ 2 h, not ≤ 1 h, because GitLab's OAuth access tokens, the only expiring native tokens
Koda holds, live 2 h and cannot be requested shorter; the token is never written on the host and is
refreshed on the desktop (§5.11). Round 6 (core4#4, #12, work4 #9): `reply_in_place`, `suppressPreview`,
the `integration_grants` registry entry, the m5-verify facts and the error codes are applied.

Round 8 requests, satisfied by their owners (closing pass): L00 §4.1 Integrations row adds `ihg_` (integration host grant); L03 §5.12 owns the
external-URL scheme allow-list used in §5.1 and L01 §3.6 applies it; L17 §5.10.7 provides
`taskSync.onAccountRemoving(accountId)` called by §5.7 step 4; L18 §5.12 / §5.7.3 accept the
`{ source, accountId, vendorItemId, runId }` records of §5.9; L24b `HostOwedView` shows `revoke_owed`
rows whose account is gone (by `account_label`); L02 §2.3 notes the `integration_host_grants`
column changes.

### Contracts (coordinator, at the owning milestone)

- Domain types (R18, M5): `IntegrationActivity.agentId?`, `IntegrationActivity.action` as
  `{ key, params }`, `Integration.auth` values of §9.
- `integrations.setAllowOnHosts`, `IntegrationAccount.allowOnHosts`, warning key
  `integrations.host_token_risk` (§5.11).
- (R64, R69) catalogue schema of §2.1 (`kind: 'link'`, the connector list with `microsoft`,
  `native`, `link`, `events`, `regions`, `delivery`, `verification`); `AuthMethod` types
  `authorize-token` and `client-credentials` and `extraParams`; procedures
  `integrations.setApiCredential` and `integrations.authorizeHost`;
  `IntegrationAccount.apiCredential: boolean`, `region`, `hostGrants`; error codes
  `integrations.api_credential_invalid`, `integrations.api_credential_wrong_account`,
  `integrations.host_grant_unsupported`, `integrations.host_not_allowed`,
  `integrations.whatsapp_template_required`, `integrations.scope_missing`,
  `integrations.not_connected`, `integrations.api_credential_required`; retire
  `integrations.region_unsupported`; key
  `integrations.postgres_tls_risk` (`integrations.unverified_notice` is gone since R5941); dependencies for the Postgres wire client and the Discord
  Gateway client (one maintained package each, chosen at M6).
- Round 8: procedures `integrations.revokeHostGrant` and `integrations.confirmHostGrantRevoked`
  (local-only); error codes `integrations.host_grant_not_found`, `integrations.limit_reached`; `integration_host_grants`
  `integration_id`, `account_label` and nullable `account_id`; catalogue `toolPolicy.createdIdPath`;
  native connector results `vendorItemId`; `integrations.account_exists` becomes a notice key on a
  completed flow.
- Round 6: `integration_grants.reply_in_place` and `setAgentAccess` input `replyInPlace` (key
  `guardrails.reply_in_place_risk`); catalogue `toolPolicy.suppressPreview`; the
  `integration_host_grants` columns of §2.2 and `IntegrationAccount.hostGrants[]` as
  `{ id, hostId, kind, status, revocation }`; error codes `integrations.sql_multiple_statements`,
  `integrations.sql_unparsable`, `integrations.sql_not_read_only`; dependency `libpg-query` (WASM
  build) for the Postgres parse step.

- (R5823–R5826) `IntegrationView.regions[].mcp` is `false` where the vendor runs no MCP server;
  catalogue parts `redirectHost` and `registration` of §2.1; the schema of §5.3.1 in
  `src/contracts/integration-clients.ts`; `integrations.registration_missing` carries `name` and
  `integrations.cli_missing` carries `tool`.

### Project owner and maintainers

- Choose the project domain and GitHub organisation that host `KODA_CIMD_URL` (§5.3), set up
  CODEOWNERS and branch protection for `site/oauth/`, and register the GitHub OAuth App and GitLab
  application under that organisation (R49, R553). These gate activation of the respective project clients.
- Register Koda's Google client (and apply for verification of the Calendar, `drive.file` and
  YouTube scopes), the Dropbox app (and production status), the Microsoft multi-tenant Entra app
  (publisher verification) and the Zoom app under the project organisation, then put the ids into
  `resources/catalogue/oauth-clients.json` (§5.3.1,
  [maintainer guide](../../research/integrations/client-registration.md)).

### Spikes

- **m5-verify, host grants (edge4#11):** per vendor with an `oauth-grant` row in §5.11, whether
  revoking the initial (superseded) refresh token at the revocation endpoint revokes the whole token
  family, and whether revoking one grant revokes sibling grants of the same client and user (the
  desktop's own grant); where it does, the host grant's `revocation` is `manual`, so removing a host
  install never disconnects the desktop. The answer sets `revocation` (`endpoint` or `manual` with
  the vendor's revoke URL). Owner: L16 spike.
- **M0 spike (`m5-verify`):** record the exact search and fetch tool names of the Notion and
  Confluence MCP servers that L13 §5.1 calls, and the native read operations and fields of the
  `google` Drive, `dropbox` and `microsoft` connectors (§5.12), in
  `docs/research/integrations/<id>.md`; L13 names them in its §5.1 from the result. Owner: L16
  spike, then L13.

## 12. Native dispatch details for §5.12 at M6

- **Native account methods (R2780).** Use Secure Form fields for Trello's
  supplied key and token, Bitbucket's API token and email and all application
  grant fields. For Shopify, accept the shop slug in the account option and
  retain the canonical store origin across reconnects. Pin Admin GraphQL
  2026-07. Verify the shop and installed scopes. Reject GraphQL errors,
  mutation user errors and missing receipts. Supply idempotency keys for
  inventory changes and refunds. Obtain temporary grant tokens only at the
  store or Zoom grant endpoint. An API-key YouTube connection can read public
  data only. For caption access and video edits verify channel ownership.
- **Native dispatch (R2781).** The catalogue fixes permissions and recipient
  arguments. Send a Gmail draft with its explicit reviewed recipients and
  content. Place binary file results and attachments in session storage.
  Accept only a scoped Secure Form for a deployment setting. Bind Vercel
  requests to the supplied team and expose environment names alone.
  Keep the REST region for Intercom. A successful promotion submission
  acknowledges acceptance and does not attest that production changed.
- **File destinations (R2782).** Discover SharePoint sites before drives.
  Resolve download metadata on Graph for the selected drive and item.
  Accept only its HTTPS tenant origin under sharepoint.com, a download.aspx
  path under _layouts/15 and a temporary authorization parameter. For a page of a
  personal OneDrive accept files.1drv.com, or that path on my.microsoftpersonalcontent.com.
  For Zoom, accept the meeting transcript API's HTTPS recording download
  path on zoom.us or one subdomain. Send these requests without account
  headers or cookies, with an exact origin policy, no redirects and the
  file size limit. Never surface the temporary URL.
- **Native forge writes (R2783).** Verify the selected GitLab project's
  repository_object_format before approving the full SHA or invoking a
  branch push. Only advertise push with an installed Git dispatcher.
  Bitbucket approval requires acceptance of the head race and an immediate
  head check. Rerunning a commit pipeline creates a new execution of the
  specified commit. Never infer a failed-job retry.
- **Account routing (R2784).** Mixed connectors require the account method
  for the chosen transport. Require a reviewed matching definition for MCP
  and an exact catalogue operation for REST. Check Shopify's actual scopes
  even for a supplied Admin token. Exclude YouTube public keys from writes
  and caption reads. Zoom transcript and detail reads require distinct
  opt-in permissions. Respect the current grant on every dispatch.
- **Per-call native authority (R3333).** A GitLab push adds publication and
  network risk to the declared write. Verify the requested project by its
  numeric ID, namespace path and object format. After approval, require the
  [GitLab Branches API](https://docs.gitlab.com/api/branches/) to return the
  exact branch with `protected=false` and `can_push=true`. A new branch or
  insufficient REST access denies this connector operation. The independent
  Git push tools retain their own rules. Wait for a new Secure
  Form on every Vercel environment write. An optional supplied form ID
  never identifies an answer. Suspend the transport timer only for the
  input wait. Send one request. Treat an ambiguous response as an
  unknown outcome and return only the verified key on success.
- **Invocation lifetime (R3335).** Before resolving credentials, bind the
  live agent, account, session, step, operation, effective classes and
  argument digest. Require the current grant and the recorded decision.
  Check again after waits and before each effect. A stopped run, a revoked
  account or a changed destination invalidates the binding. The deployment
  form must display the original key, target, team, project, account,
  requesting agent, run and origin until the person submits the value.
  Require the displayed origin to equal the transport destination.
  Never store that value as a secret or include it in the tool result.
- **Binary results (R3335).** Limit the sum of all attachments in one
  native call to 25 MiB. Reject paths, control characters, active
  credentials and secret references. Use the digest as the blob identity
  and attach inert data to the producing step. Reserve agent and workspace
  storage before writing. Release both reservations on success or failure.
  A native attachment alone gives no permission to display a blob.
- **GitLab publication (R3335).** Use the signed account and project
  selection for the current checkout. Require one permitted HTTPS remote,
  the exact repository path, branch and full HEAD on the prepared Git
  operation. Recheck after the branch lookup. Reconcile the remote ref
  before attempting a non-force push through the existing Git executor.
