# L03 — Secrets and application security

Milestone: M0 (Electron hardening, `app://`, CSP, fuses, input validation) and M1 (vault, Secure
Form, redaction, env allow-list, folder trust, audit); the row MAC of §5.14 with the overlay
`guardrail_narrowings` and `tool_definitions.mac` at M3, with L08 and L09 that rely on it (L00 §7).
Depends on: L00, L01, L02.

## 1. Purpose and scope

This document specifies how Koda keeps secrets and how the application defends itself:

- the **vault**: one random data key, wrapped by async `safeStorage` (desktop), a passphrase KDF
  (headless or by choice); AEAD per secret; fail-closed on
  plaintext OS backends; recovery, backup, re-key, and recovery when an app signature changes;
- `secret://` references bound to an owner, an agent and allowed origins; masking, reveal, the
  Secure Form, redaction of logs, events and tool output;
- the clean **environment allow-list** for every child process (the only such list);
- the row MAC that protects guardrail-critical rows from writers outside the Core;
- **Electron hardening**: `app://` protocol, strict CSP, sandbox, navigation and permission
  handlers, session egress block, fuses, path grants for picked and dropped files;
- **rendered-content exfiltration** controls: image proxy with allow-list or click-to-load,
  opaque-origin frames for HTML artifacts and MCP Apps, the parameterised SSRF guard;
- IPC input validation rules beyond L01, folder trust, the audit trail and the threat model.

Not covered here: guardrail decisions, approvals, taint and egress policy for tools (L09); the file
denylist and the path-check algorithm (L09 §5.9, core#17); MCP server trust and OAuth (L15, L16);
remote server authentication, TLS and pairing (L24); SSH host keys (L24b); sandboxing of shell
commands (L09, L08); packaging, signing and release tracks (L29).

Screens served: Providers (API key entry, masked key), Integrations (MCP env, write-only), chat
`form` blocks rendered as Secure Form, Settings → Privacy & data (vault status, recovery
passphrase, audit log, image hosts), the folder-trust dialog, the vault-unavailable/locked/unreadable
screens.

## 2. Data model

`secrets` and `vault_keys` columns are in L02 §2.2 (including `allowed_origins`,
`requested_by_agent`). The columns and tables the M1 schema defers to a later milestone
(`secure_forms.run_id`, `guardrail_narrowings`, both M3) are listed in L02 §5.4, "Columns deferred
to their owning milestone (R98)". Tables defined here:

**`trusted_folders`**

| Column      | Type    | Null | Default      | Notes                                                 |
| ----------- | ------- | ---- | ------------ | ----------------------------------------------------- |
| path        | TEXT    | no   | —            | PK; realpath, NFC, no trailing separator              |
| granted_at  | INTEGER | no   | —            |                                                       |
| granted_by  | TEXT    | no   | —            | principal (always `local-desktop` today)              |
| config_hash | TEXT    | yes  | —            | config digest or signed Code review envelope (§5.13)  |
| revoked_at  | INTEGER | yes  | —            |                                                       |
| mac         | TEXT    | no   | `'unsigned'` | row MAC (§5.14); `'unsigned'` until M3 seals it (§11) |

**`media_allowlist`**

| Column      | Type    | Null | Default | Notes                                                                                                                                                  |
| ----------- | ------- | ---- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| host        | TEXT    | no   | —       | PK, lowercase ASCII (punycode), exact host match                                                                                                       |
| source      | TEXT    | no   | —       | `default \| user`                                                                                                                                      |
| path_prefix | TEXT    | yes  | —       | `default` rows only: the URL path must match at a segment boundary before any cache read and on every redirect. NULL covers the whole host (user rows) |
| added_at    | INTEGER | no   | —       |                                                                                                                                                        |

Defaults, each limited to a path prefix (storage-secrets #8): `avatars.githubusercontent.com`
(`/u/`), `secure.gravatar.com` (`/avatar/`), `gitlab.com` (`/uploads/-/system/user/avatar/`). For a
URL matched by a `default` row the query string is dropped before the fetch, so a parameter such as
a default-image URL never reaches the host. Apply this to each automatic image and block request,
including each redirect destination, before sending it. Explicit one-time grants cover the original
URL and its redirects. User rows are host-wide, and the "Always load from this
host" dialog says so (key `media.always_load_host_wide`). The user can remove defaults.

`media.listHosts` returns `{ items: [{ host, source, pathPrefix }] }` in ASCII host order.
A default has a directory prefix and a user grant covers the whole host. Both local commands
publish on `vault` in the same transaction and emit the corresponding audit event with
`{ host }` when the row changes. Removing an absent grant succeeds. Every window derives
automatic loading from this list and a known clean session. A click belongs to that image
instance only. The Core checks the current grant before serving even a cached image (R203).

**`secure_forms`**

| Column                   | Type    | Null   | Default     | Notes                                                                                                                                             |
| ------------------------ | ------- | ------ | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| id                       | TEXT    | no     | —           | PK `sfm_` ULID; the `requestId` / `secretFormId` of the contract                                                                                  |
| origin                   | TEXT    | no     | —           | `agent` (from `request_secret`, L08) \| `ui` (opened by an owner screen, §5.4)                                                                    |
| run_id                   | TEXT    | yes    | —           | FK `runs(id)` ON DELETE CASCADE; required when `origin = 'agent'`; added at M3 (R98), until then the "required" check is enforced in code         |
| agent_id                 | TEXT    | yes    | —           | requesting agent; required when `origin = 'agent'`                                                                                                |
| conversation_id          | TEXT    | yes    | —           |                                                                                                                                                   |
| target_origins           | TEXT    | yes    | —           | JSON array of origins the value may be sent to (`https://github.com`); required when `origin = 'agent'`; shown on the form                        |
| purpose_key              | TEXT    | no     | —           | message key shown above the form; agent forms also show the agent's free-text purpose, labelled as written by the agent                           |
| fields                   | TEXT    | no     | —           | JSON `{ name, labelKey?, label, kind: 'secret'\|'text'\|'otp', required, secretKind }[]` (≤ 8 fields; `kind: 'secret'` is L08's `FormField.kind`) |
| state                    | TEXT    | no     | `'pending'` | §4.2                                                                                                                                              |
| result_refs              | TEXT    | yes    | —           | JSON `{ [name]: 'secret://sec_…' }`                                                                                                               |
| claimed_by               | TEXT    | yes    | —           | `<owner_kind>:<owner_id>` once an owner command claimed the refs (`ui` forms)                                                                     |
| expires_at               | INTEGER | no     | —           | created + 30 min                                                                                                                                  |
| created_at / answered_at | INTEGER | no/yes | —           |                                                                                                                                                   |

The agent never chooses the owner of a secret: refs from an `agent` form are owned by
`agent:<agent_id>` with `requested_by_agent = agent_id` and `allowed_origins = target_origins`; refs
from a `ui` form are unowned until the owner command claims them (§5.4).

In memory only: path grants (§5.8), the redactor automaton (§5.6), the data key and the row-MAC key.

**`guardrail_narrowings`** (the overlay of §5.14 item 1; not MAC-covered, by design: a row can only
narrow, core5#1)

| Column  | Type    | Null | Default | Notes                                                                                         |
| ------- | ------- | ---- | ------- | --------------------------------------------------------------------------------------------- |
| id      | INTEGER | no   | —       | PK AUTOINCREMENT                                                                              |
| tbl     | TEXT    | no   | —       | a `COVERED_ROWS` table of kind `default`; for a revocation (`col = '*'`) any covered table    |
| row_key | TEXT    | no   | —       | the row's registry key                                                                        |
| col     | TEXT    | no   | —       | a covered column of that entry, or `'*'` for a revocation (§5.14 item 1, storage-secrets #13) |
| value   | TEXT    | no   | —       | JSON; applied only through the owner's `narrower`; `"revoked"` when `col = '*'`               |
| at      | INTEGER | no   | —       |                                                                                               |
| by      | TEXT    | no   | —       | principal (fills `engaged_by`/`engaged_at` for the kill switch at merge)                      |

Index `(tbl, row_key)`. Emptied by every sealing step (§5.14).

Outside `koda.db`: the **guardrail anchor** of §5.14 (macOS: a Keychain item written by main; other
platforms: the sealed `kernel_meta` value `guardrail.anchor`, L02 §2.2).

Audit records are `events` rows with `audit = 1` (L02 §2.2); the list is §5.12.

## 3. Contract

| Name                                                     | Kind                      | Input                                                                                                                                                                                                       | Output                                                                                                                                                                                                                       | Access                                            | Errors                                                                                                                          |
| -------------------------------------------------------- | ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `vault.status`                                           | query                     | `{}`                                                                                                                                                                                                        | `{ state: VaultState, method: 'safe-storage'\|'passphrase'\|null, backend: string\|null, recoverySet: boolean, keyCreatedAt }`                                                                                               | remote-allowed                                    | —                                                                                                                               |
| `vault.setup`                                            | command                   | `{ method: 'safe-storage' } \| { method: 'passphrase', passphrase }`                                                                                                                                        | `{ ok: true }`; from `unlocked` it re-wraps the current data key under the given method (change passphrase, switch method; no new key, §5.2)                                                                                 | local-only, sensitive                             | `vault.unavailable`, `vault.weak_passphrase`, `vault.invalid_state` (from `locked` or `unreadable`)                             |
| `vault.unlock`                                           | command                   | `{ passphrase } \| { recoveryPassphrase } \| { retryKeychain: true }`                                                                                                                                       | `{ ok: true }`                                                                                                                                                                                                               | local-only, sensitive, idempotent                 | `vault.wrong_passphrase`, `vault.unreadable`, `rpc.rate_limited`                                                                |
| `vault.setRecoveryPassphrase`                            | command                   | `{ passphrase } \| { remove: true }`                                                                                                                                                                        | `{ ok: true }`                                                                                                                                                                                                               | local-only, sensitive                             | `vault.locked`, `vault.weak_passphrase`                                                                                         |
| `vault.rekey`                                            | command                   | `{ passphrase?, recoveryPassphrase? } \| { passphrase?, dropRecovery: true }`: `passphrase` required in passphrase mode; `recoveryPassphrase` or `dropRecovery` required when a recovery wrap exists (§5.2) | `{ ok: true, rewrapped: number }`                                                                                                                                                                                            | local-only, sensitive                             | `vault.locked`, `vault.wrong_passphrase`, `rpc.invalid_input` (a required field missing)                                        |
| `vault.reset`                                            | command                   | `{ confirm: 'RESET' }`                                                                                                                                                                                      | `{ orphaned: number }`                                                                                                                                                                                                       | local-only, native confirm                        | `vault.invalid_state` (from `uninitialized`, `unavailable` or `unlocked`: only `locked` and `unreadable` reset, §4.1)           |
| `secrets.list`                                           | query                     | `{ ownerKind?, ownerId?, cursor? }`                                                                                                                                                                         | page of `{ id, kind, label, hint, ownerKind, ownerId, allowedOrigins, requestedByAgent, status, revealable, allowOnHosts, expiresAt, lastUsedAt, updatedAt, rev }` (`rev` is what `secrets.set` sends back as `expectedRev`) | remote-allowed                                    | —                                                                                                                               |
| `secrets.set`                                            | command                   | `{ id?, kind, label, value, ownerKind?, ownerId?, allowedOrigins?, expectedRev? }`                                                                                                                          | `{ ref: SecretRef, hint }`                                                                                                                                                                                                   | local-only, sensitive                             | `vault.locked`, `vault.unavailable`, `vault.unreadable`, `secret.too_large`, `secret.not_found`, `db.conflict`                  |
| `secrets.delete`                                         | command                   | `{ id }`                                                                                                                                                                                                    | `{ ok: true }`                                                                                                                                                                                                               | local-only                                        | `secret.not_found`, `secret.in_use`                                                                                             |
| `secrets.reveal`                                         | command                   | `{ id }`                                                                                                                                                                                                    | `{ value }`                                                                                                                                                                                                                  | local-only, sensitive, idempotent, native confirm | `secret.not_found`, `secret.not_revealable`, `vault.locked`, `rpc.rate_limited`                                                 |
| `secrets.copy`                                           | command                   | `{ id }`                                                                                                                                                                                                    | `{ ok: true }` (main writes clipboard, clears after 60 s)                                                                                                                                                                    | local-only, sensitive, idempotent, native confirm | same as reveal                                                                                                                  |
| `secrets.setAllowOnHosts`                                | command                   | `{ id, allow: boolean }`                                                                                                                                                                                    | `{ ok: true }`                                                                                                                                                                                                               | local-only (§5.3 "Allow on hosts")                | `secret.not_found`, `secret.kind_not_host_allowed`                                                                              |
| `secrets.createForm`                                     | command                   | `{ purposeKey, fields, target: { kind: 'provider-credential' \| 'integration-connect' \| 'mcp' \| 'host' \| 'automation' \| 'remote', id? } }`                                                              | `{ requestId }` (`ui` form, §5.4)                                                                                                                                                                                            | local-only                                        | `rpc.invalid_input`                                                                                                             |
| `secrets.submitRequested`                                | command                   | `{ requestId, value: string } \| { requestId, values: Record<string, string> }` (`value` = one-field shorthand)                                                                                             | `{ ok: true, refs: Record<string, SecretRef> }`                                                                                                                                                                              | local-only, sensitive                             | `secure_form.not_found`, `secure_form.expired`, `secure_form.answered`, `vault.locked`, `secret.too_large`, `rpc.invalid_input` |
| `secrets.cancelRequested`                                | command                   | `{ requestId }`                                                                                                                                                                                             | `{ ok: true }`                                                                                                                                                                                                               | remote-allowed (declining reveals nothing)        | `secure_form.not_found`, `secure_form.answered`                                                                                 |
| `folders.trust`                                          | command                   | `{ path }` (absolute, NFC: the renderer normalises what the picker returns, §5.12)                                                                                                                          | `{ path (realpath), configFiles: string[] }`                                                                                                                                                                                 | local-only                                        | `folder.forbidden`, `fs.not_found`, `vault.locked`, `vault.unavailable` (§5.14 item 1)                                          |
| `folders.untrust`                                        | command                   | `{ path }`                                                                                                                                                                                                  | `{ ok: true }`                                                                                                                                                                                                               | local-only                                        | — (never fails on vault state: while a signed delete is not possible it is a revocation overlay row, §5.14 item 1)              |
| `folders.list`                                           | query                     | `{}`                                                                                                                                                                                                        | `{ items: { path, grantedAt }[] }`                                                                                                                                                                                           | remote-allowed                                    | —                                                                                                                               |
| `media.listHosts` / `media.addHost` / `media.removeHost` | query / command / command | `{}` / `{ host }` / `{ host }`                                                                                                                                                                              | list / ok / ok                                                                                                                                                                                                               | remote-allowed / local-only / local-only          | `rpc.invalid_input`                                                                                                             |
| `media.allowOnce`                                        | command                   | `{ url }`                                                                                                                                                                                                   | `{ value: { token }, changeSeq }` (token valid 10 min, single URL; nothing is written, `changeSeq` is the feed head)                                                                                                         | local-only                                        | `net.blocked_scheme`                                                                                                            |
| `media.blockedRedirect`                                  | query                     | `{ url }`                                                                                                                                                                                                   | `{ host: string or null }`                                                                                                                                                                                                   | local-only                                        | —                                                                                                                               |
| `links.preview`                                          | command                   | `{ url, messageId? }`                                                                                                                                                                                       | `LinkPreview` with `image`/`favicon` as `koda-blob://`                                                                                                                                                                       | remote-allowed                                    | `net.ssrf_blocked`, `net.timeout`, `net.too_large`                                                                              |
| `frames.register`                                        | command                   | `{ kind: 'artifact'\|'mcp-app', artifactVersionId? , mcpResource? }`                                                                                                                                        | `{ url: 'koda-frame://<id>/' }`                                                                                                                                                                                              | local-only                                        | `rpc.not_found`                                                                                                                 |
| `audit.list`                                             | query                     | `{ cursor?, from?, to? }`                                                                                                                                                                                   | page of audit events                                                                                                                                                                                                         | local-only                                        | —                                                                                                                               |

`SecretRef` is the string pattern `^secret://sec_[0-9A-HJKMNP-TV-Z]{26}$`. Any contract field that
holds a credential is typed `SecretRef` (or a `secretFormId`) and never a value. Device scopes for
the `remote-allowed` rows are L24's.

**Sensitive procedures are never stored in `idempotency_keys`** (storage-secrets #1, BLOCKER;
core-runtimes-tools #16). A procedure is `sensitive` (L01 §3.2) when its input or its output
carries a secret value or a passphrase: in this document `vault.setup`, `vault.unlock`,
`vault.setRecoveryPassphrase`, `vault.rekey`, `secrets.set`, `secrets.reveal`, `secrets.copy`
and `secrets.submitRequested`; in other documents any procedure whose input or output carries a
secret value (the owner marks it, and a static test, below, checks the mark). M4 extends the same protection to temporary
grants, uploads, stage reviews and private file or frame data. The additional calls are
`app.pickGrants`, `agents.importStage`, `agents.importReviews`, `skills.importStage`, `skills.file`,
`knowledge.addFolder`, `knowledge.addRepo`, `uploads.fromPaths`, `uploads.append`, `blobs.read`,
`artifacts.content`, `artifacts.frameUrl` and `frames.register`. Repeating a picker requires fresh
interaction. A grant can be consumed once, upload chunks must match the next offset and a review
is bound to its client and lifetime. Signed frame addresses must be minted again on demand.
M5 also protects client-bound form handles, transient credentials, imported configuration, resource
content, application calls, challenges and authorization events. The additional sensitive paths are
`mcp.scanImports`, `mcp.createServer`, `mcp.updateServer`,
`mcp.testDraft`, `mcp.startAuth`, `mcp.provideAuthClient`,
`mcp.readResource`, `mcp.getPrompt`, `mcp.applyImport`,
`mcp.respondElicitation`, `mcp.appAvailable`, `mcp.appToolCall`, `mcp.authFlow`,
`integrations.takeCopied`, `integrations.startConnect`, `integrations.setApiCredential`,
`integrations.setAllowOnHosts`, `integrations.connectFlow`.
M6 protects path grants, trust previews, identity and undo payloads, terminal input and
streams, private workflow inputs, log streams, and ACP setup and sign-in. The sensitive
calls are `code.getRepo`, `code.addProject`, `code.createGitProfile`,
`code.updateGitProfile`, `code.removeGitProfile`, `code.restoreGitProfiles`,
`code.dispatchWorkflow`, `code.createTerminal`, `code.writeTerminal`,
`code.attachTerminal`, `code.jobLog`, `code.explanation`, `runtimes.setPath`,
`runtimes.addAcpAgent`, `runtimes.trustAcpAgent` and `runtimes.signIn`.
M9 protects the pictures of a page or of the screen and what the person types during a take-over
(L23 §5.8). The sensitive calls are `computer.live`, `computer.sessions.frames`,
`computer.takeover.view` and `computer.takeover.input`.
M10 protects the pairing code, its digits, the proof of a device, the address of its push service and
the variables of a host. The sensitive calls are `remote.pairing.start`, `remote.pairing.claim`,
`remote.pairing.result`, `remote.verify`, `remote.push.subscribe`, `hosts.get`, `hosts.create`,
`hosts.update` and `hosts.test`.
A UI form stores its originating client, target kind and optional target id alongside its
purpose. Check these before submit, cancel, probe or claim. A different client or an
unrelated owner sees `secure_form.not_found`. Legacy UI requests without provenance
expire without reuse. Agent forms retain their run and origin checks (R741, ADR 0084).
A form can be claimed once for its target. An unfinished flow belongs to one client. Retry starts
a new attempt and cannot reuse another flow's authority.

For a `sensitive` procedure the Core writes **no** `idempotency_keys` row — no `result`, no `input_hash`, no row at
all — and accepts and ignores an `idempotencyKey` sent with it (the input schema allows the field,
so a client that sends one is not refused); the renderer sends none and never retries one
automatically (L01 §5.10, L30 §5.4). Retry safety comes instead from:

| Procedure                                        | Why a repeat is safe                                                                                                                                          |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vault.unlock`, `secrets.reveal`, `secrets.copy` | naturally idempotent (declared `idempotent: true`); a repeat unlocks an unlocked vault (no-op) or reveals again under the same confirm and rate limit         |
| `vault.setup`, `vault.setRecoveryPassphrase`     | a repeat re-wraps the same data key under the same passphrase (§5.2); the outcome marker is `vault.status` (`method`, `recoverySet`)                          |
| `vault.rekey`                                    | not repeated by any client; the outcome marker is `vault.status.keyCreatedAt` and the `vault.rekeyed` audit event, which the client reads before asking again |
| `secrets.set`                                    | `expectedRev` (`db.conflict` on a repeat of an applied update); a create is repeated only by the user                                                         |
| `secrets.submitRequested`                        | single answer: a repeat gets `secure_form.answered`, and the form's `state` (`submitted`) is the outcome marker                                               |

Hashes of these inputs are never stored anywhere (the `input_hash` of every other row is keyed
per boot, L02 §2.2), so no table or backup is a guessing oracle for a passphrase.

**Topics** (L00 §4.6). Vault state, the secrets list (labels and status, never values), trusted
folders and image hosts publish on the topic `vault`; a change of an owned secret's status also
publishes the owner's topic (`providers`, `integrations`, `integration:<id>`, `mcp`, `hosts`,
`automations`), so the Providers, Integrations, MCP and Hosts screens refresh on `vault.unlocked`.

"Native confirm" means the Core asks main through HostBridge `os.confirm { titleKey, detailKey,
params }` and proceeds only on an affirmative answer from a native dialog (macOS: Touch ID prompt
via `systemPreferences.promptTouchID` when available, otherwise a native dialog). A compromised
renderer cannot answer it. These procedures (`vault.reset`, `secrets.reveal`, `secrets.copy`, and
L02's restore, import, export, wipe and backup delete) declare `nativeConfirm` in their metadata
(L01 §3.2) and have the 600 000 ms user-wait `timeoutMs`, so the deadline covers the user's answer.

### 3.1 Internal ports (Core)

| Port                                                                      | Used by                                                                                    | Behaviour                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `secrets.resolve(ref, { runId?, agentId?, targetOrigin? })`               | tools, providers, L16, L23                                                                 | decrypts at use time; enforces §5.4 binding (`secret.origin_mismatch`, `secret.wrong_agent`); registers the value with the redactor                                                                                                                                                                                                                                                                                                                                                               |
| `secrets.resolveForSpawn(refs, { childId })` → env entries                | L15 (MCP stdio), L24b                                                                      | as `resolve`; values also primed into the redactor scope of that child's stderr and output (§5.6)                                                                                                                                                                                                                                                                                                                                                                                                 |
| `secrets.claimForm(formId, { ownerKind, ownerId })` / `peekForm`          | L04, L16, L24b, L18, L24                                                                   | binds the refs of a submitted `ui` form to their owner; `peekForm` resolves without claiming (provider key test)                                                                                                                                                                                                                                                                                                                                                                                  |
| `secrets.bindUnbound(owner, allowedOrigins)`                              | L04                                                                                        | binds an owner's secrets that have no destination yet (`allowed_origins IS NULL`) to `allowedOrigins`, in the owner's transaction; never re-binds a bound one (L04 §7: provider keys saved before M2 bound them)                                                                                                                                                                                                                                                                                  |
| `secrets.deleteOwned(ownerKind, ownerId)`                                 | L04, L15, L16, L18, L24b                                                                   | deletes every secret of an owner when the owner is removed or disconnected                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `redactor.redact(text)` → `{ text, hits }`                                | logs, events, L08 §5.3 step 7                                                              | §5.6                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `redactor.stream(scopeId)` → `{ push(chunk) → text, end() → text }`       | L08 (live `tool.output` deltas, shell-job ring files, `shellJobs.output`)                  | §5.6 streaming mode: holds back the last `maxSecretLength − 1` characters of each chunk until the next chunk or `end()` so a value split across chunks is still caught                                                                                                                                                                                                                                                                                                                            |
| `redactor.containsSecret(text)` → boolean                                 | L11 `remember`, L15 (args, URL userinfo, path and query, header values of a server config) | true if a known value or a pattern matches                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `redactor.prime(scopeId, values)` / `release(scopeId)`                    | L23 (page life), L15, L22                                                                  | adds exact values for one scope (a browser page, a child's stderr); released when the scope ends                                                                                                                                                                                                                                                                                                                                                                                                  |
| `vault.prepareCovered(changes: { table, key, op, values? }[])` → `ticket` | L05, L08, L09, L10, L16, L26                                                               | §5.14 write protocol (storage-secrets #3): async, called **before** the caller's `db.write`; takes the covered-write mutex, reads the epoch and `row_versions`, computes the next `guardrail_state` bytes and `H′` from the keys (and, for a write to `guardrail_state` itself, its new covered values) and performs step 1; fails `vault.locked` (`params.reason = 'anchor_unavailable'`) when main does not answer step 1 within 2 s; a ticket is released after its commit or after 5 s unused |
| `vault.rowMac(table, key, canonicalBytes, tx, ticket)` / `verifyRowMac`   | L05, L08, L09, L10, L16, L26                                                               | §5.14: signs synchronously inside the caller's `db.write` with the ticket's version, writes the epoch and `row_versions`; fails `db.conflict` (the command retries) when the stored epoch is no longer the ticket's; refused while not `unlocked` (narrowings and revocations go to `guardrail_narrowings` instead, §5.14 item 1)                                                                                                                                                                 |
| `COVERED_ROWS` registry (`core/secrets/covered-rows.ts`)                  | L02 (import, restore), owners                                                              | §5.14: the single list of covered tables, their canonical columns, defaults, `narrower` order and sanitize action                                                                                                                                                                                                                                                                                                                                                                                 |
| `net.guardedFetch(consumer, url, { etag?, lastModified?, sessionId? })`   | L03, L08, L13, L15, L24                                                                    | §5.11; returns `304` without a body when the conditional request matches (L13)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `paths.grant(paths, clientId)` / `paths.redeem(token)`                    | L01 bridge, L02, L10, L12, L13, L14                                                        | §5.8                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

### 3.2 Events

Domain events (all `audit = 1`; payloads as in `src/contracts/events.ts`):

- `secret.created`, `secret.updated`, `secret.deleted`, `secret.revealed`, `secret.copied`
  `{ secretId, kind, label, ownerKind, ownerId }`; `secret.origin_mismatch` adds
  `{ targetOrigin, allowedOrigins }`.
- `vault.setup { method, rewrapped }` (`rewrapped`: an unlocked vault's key re-wrapped, §5.2),
  `vault.unlocked { via }` and `vault.unlock_failed { via, failures }` (`via` = `boot` \|
  `passphrase` \| `recovery` \| `keychain-retry`; `failures` = consecutive failures),
  `vault.recovery_changed { set }`, `vault.rekeyed { keyId, rewrapped }`,
  `vault.reset { keyId, orphaned }`.
- `folder.trusted { path, configFiles }`, `folder.untrusted { path }`.
- `secure_form.requested`, `secure_form.submitted`, `secure_form.cancelled`
  `{ formId, origin, purposeKey }`.

Also `media.host_added`, `media.host_removed`, `row_mac.invalid { table, id, cause, action, found }`
(also an inbox item, L25; `cause` = `unsigned` \| `bad_mac` \| `replayed` \| `inserted` \| `deleted`,
`action` = `reset` \| `deleted`, `found` = the covered columns as they were found, §5.14; for
`guardrail_state` `found` omits `row_versions` and carries its SHA-256 instead, so the payload
stays within the 16 KiB cap of L02 §2.2),
`guardrails.anchor_unconfirmed { rows }` (§5.14; `rows` = the covered rows that allow more than their
defaults), `vault.host_key_mismatch { hostId }` (§5.1.1, emitted on
the desktop when the host reports it). Payloads hold ids, kinds, labels and origins, never secret
values.

Consumed: `run.completed`/`run.failed`/`run.cancelled` (expire the run's pending forms).

### 3.3 Error codes defined here

| Code                           | Retryable | Meaning                                                                                                                                                                                                                                                   |
| ------------------------------ | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vault.locked`                 | yes       | vault not unlocked yet (passphrase mode, or boot in progress); `params.reason = 'anchor_unavailable'` when the vault is `unlocked` but main did not answer the anchor call of a covered write (§5.14), so the client shows a retry, not the unlock screen |
| `vault.unavailable`            | no        | no secure OS backend and no passphrase set (also a covered write on a headless Core before `vault init`, §5.14 item 1)                                                                                                                                    |
| `vault.invalid_state`          | no        | the vault command is not defined in the current state (`params.state`; §4.1)                                                                                                                                                                              |
| `vault.unreadable`             | no        | the wrapped key cannot be unwrapped here                                                                                                                                                                                                                  |
| `vault.wrong_passphrase`       | no        | passphrase does not unwrap the key                                                                                                                                                                                                                        |
| `vault.weak_passphrase`        | no        | passphrase under 12 characters                                                                                                                                                                                                                            |
| `secret.not_found`             | no        |                                                                                                                                                                                                                                                           |
| `secret.in_use`                | no        | an owner still references the secret                                                                                                                                                                                                                      |
| `secret.not_revealable`        | no        | kind never revealable (§5.3)                                                                                                                                                                                                                              |
| `secret.too_large`             | no        | value over 64 KiB                                                                                                                                                                                                                                         |
| `secret.origin_mismatch`       | no        | target origin not in `allowed_origins` (§5.4)                                                                                                                                                                                                             |
| `secret.wrong_agent`           | no        | ref requested by another agent (§5.4)                                                                                                                                                                                                                     |
| `secret.request_tainted`       | no        | `request_secret` called from a tainted run (§5.4)                                                                                                                                                                                                         |
| `secure_form.not_found`        | no        |                                                                                                                                                                                                                                                           |
| `secure_form.expired`          | no        |                                                                                                                                                                                                                                                           |
| `secure_form.answered`         | no        | the one "already answered" code for Secure Forms (core#32)                                                                                                                                                                                                |
| `folder.forbidden`             | no        | folder cannot be trusted (§5.13)                                                                                                                                                                                                                          |
| `folder.untrusted`             | no        | operation needs a trusted folder                                                                                                                                                                                                                          |
| `fs.not_found`                 | no        | path does not exist                                                                                                                                                                                                                                       |
| `net.ssrf_blocked`             | no        | address rule refused the target (§5.11)                                                                                                                                                                                                                   |
| `net.unreachable`              | yes       | the guarded fetch could not reach the host: DNS lookup failed, no address, connect failure (§5.11; R121)                                                                                                                                                  |
| `net.blocked_scheme`           | no        | scheme not allowed for the use: not `http`/`https` for a fetch (§5.11); not on the external-URL allow-list for an OS open (§5.12)                                                                                                                         |
| `net.timeout`                  | yes       | consumer timeout passed                                                                                                                                                                                                                                   |
| `net.too_large`                | no        | consumer size cap passed                                                                                                                                                                                                                                  |
| `env.secret_name`              | no        | user-declared env var name matches the secret pattern (§5.5)                                                                                                                                                                                              |
| `path.grant_invalid`           | no        | unknown, expired or reused path grant (§5.8)                                                                                                                                                                                                              |
| `vault.key_file_insecure`      | no        | host `vault.key` has the wrong owner, mode, DACL or file type (§5.1.1)                                                                                                                                                                                    |
| `secret.kind_not_host_allowed` | no        | "Allow on hosts" asked for a kind other than `login` (§5.3)                                                                                                                                                                                               |
| `vault.host_key_mismatch`      | yes       | a host vault entry fails authentication under every key file (§5.1.1)                                                                                                                                                                                     |

Path denials (denylist, outside scope, races) use L09's codes (L09 §5.9).

## 4. State machines

### 4.1 Vault

| State                                | Event                                                                                                                             | Next                                                                        | Trigger |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ------- |
| uninitialized                        | boot, desktop, backend secure (every first boot, including the first boot after an import, whose archive has no `vault_keys` row) | unlocked (data key created, wrapped by `safeStorage`)                       | Core    |
| uninitialized                        | boot, desktop, backend `basic_text`/unknown                                                                                       | unavailable                                                                 | Core    |
| uninitialized                        | `vault.setup { method: 'safe-storage' }`, backend secure (a setup that arrives before the boot step finished)                     | unlocked (same as the boot row; the second call is a no-op)                 | user    |
| uninitialized                        | `vault.setup { passphrase }` (desktop by choice; headless `koda-core vault init`)                                                 | unlocked (passphrase mode)                                                  | user    |
| unavailable                          | `vault.setup { passphrase }`                                                                                                      | unlocked (passphrase mode)                                                  | user    |
| unavailable                          | `vault.setup { method: 'safe-storage' }`                                                                                          | unavailable (`vault.unavailable`)                                           | user    |
| locked                               | boot, safe-storage method, unwrap ok                                                                                              | unlocked                                                                    | Core    |
| locked                               | boot, unwrap fails or check value mismatches                                                                                      | unreadable                                                                  | Core    |
| locked                               | boot, passphrase method                                                                                                           | locked (UI asks)                                                            | Core    |
| locked                               | `vault.unlock { passphrase }` ok                                                                                                  | unlocked                                                                    | user    |
| locked                               | wrong passphrase                                                                                                                  | locked (attempt counted)                                                    | user    |
| locked                               | `vault.unlock { recoveryPassphrase }` ok                                                                                          | unlocked                                                                    | user    |
| locked                               | `vault.reset` (native confirm; forgotten passphrase)                                                                              | unlocked (new key; all secrets `orphaned`)                                  | user    |
| unreadable                           | `vault.unlock { retryKeychain }` ok (user allowed the OS prompt)                                                                  | unlocked                                                                    | user    |
| unreadable                           | `vault.unlock { recoveryPassphrase }` ok                                                                                          | unlocked (re-wrapped with current method)                                   | user    |
| unreadable                           | `vault.reset`                                                                                                                     | unlocked (new key; all secrets `orphaned`)                                  | user    |
| unlocked                             | `vault.rekey`                                                                                                                     | unlocked (new active key)                                                   | user    |
| unlocked                             | `vault.setup { method … }` (change passphrase, switch method)                                                                     | unlocked (current data key re-wrapped; no new key; recovery wrap unchanged) | user    |
| unlocked                             | shutdown                                                                                                                          | locked (key zeroed)                                                         | Core    |
| locked, unreadable                   | `vault.setup`                                                                                                                     | unchanged (`vault.invalid_state`)                                           | user    |
| uninitialized, unavailable, unlocked | `vault.reset`                                                                                                                     | unchanged (`vault.invalid_state`)                                           | user    |

While not `unlocked`, every secret read fails with `vault.locked` / `vault.unreadable` /
`vault.unavailable`; providers, accounts and MCP servers using secrets show "needs attention" with a
link to the vault screen; runs that need a secret are held with reason `credentials` (L00 §5.1,
L06) and released on `vault.unlocked`. Boot never blocks on the vault (L01 §5.2): the key creation
of the first boot is an async step after `ready`. `locked → reset` removes the dead end of a
forgotten passphrase (core#38).

A desktop with a secure backend is therefore never left `uninitialized` (storage-secrets #2): a user
who skips onboarding, or connects only an agent CLI subscription or a local model server, still has
a key, so grants (trust, Always-allow, raised modes, acknowledgements) can be signed. Where no key
can exist yet — `unavailable` on the desktop, a headless Core before `vault init` — a covered write
that is not a narrowing fails `vault.unavailable`, whose screen is the passphrase card; L26's "I'll
do this later" says that permissions cannot be granted until a passphrase is chosen.

### 4.2 Secure Form

| State                           | Event                               | Next                               | Trigger                  |
| ------------------------------- | ----------------------------------- | ---------------------------------- | ------------------------ |
| pending                         | `secrets.submitRequested` valid     | submitted                          | user (desktop only)      |
| pending                         | `secrets.cancelRequested`           | cancelled                          | user (desktop or device) |
| pending                         | 30 min elapsed                      | expired                            | Core (job)               |
| pending                         | run cancelled/ended (`agent` forms) | cancelled                          | Core                     |
| submitted (`ui`)                | owner command claims the refs       | submitted, `claimed_by` set        | Core                     |
| submitted (`ui`), unclaimed     | `expires_at` passed                 | expired (refs deleted)             | Core (job)               |
| submitted / cancelled / expired | any answer                          | unchanged (`secure_form.answered`) | —                        |

First answer wins across windows and devices (single conditional `UPDATE … WHERE state='pending'`).
Submission is local-only (R14): a secret typed on a phone would cross the relay and a device that
can be lost, so paired devices render the block without its fields, with "Enter this in Koda on your
computer" and only Cancel. Their data layer also refuses every local-only command that carries a
secret before it is sent: a refusal of the Core would come after the secret had left the phone
(R5676).

### 4.3 Folder trust

| State     | Event                                          | Next                                                                                                                                                                                        |
| --------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| untrusted | `folders.trust` (user, local)                  | trusted                                                                                                                                                                                     |
| trusted   | `folders.untrust`                              | untrusted (tools and config reading stop at once; while a signed delete is not possible the row stays with a revocation overlay row and is treated as absent until the merge, §5.14 item 1) |
| trusted   | project config hash differs from `config_hash` | trusted, config pending re-consent (§5.13)                                                                                                                                                  |
| trusted   | row MAC invalid, unsigned or replayed (§5.14)  | untrusted (row deleted, `row_mac.invalid`)                                                                                                                                                  |

## 5. Rules and limits

### 5.1 Vault

- **Data key**: 32 random bytes (`crypto.randomBytes`), created once, held only in Core memory as a
  `Buffer`, zero-filled at shutdown. It never crosses the client contract.
- **Desktop wrap**: the Core sends `vault.wrap { key: base64 }` to main, which calls
  `safeStorage.encryptStringAsync`; unwrap uses `decryptStringAsync`. Main keeps no copy. One
  unwrap per boot. Before creating the key, main reports `safeStorage.getSelectedStorageBackend()`
  (Linux) and `isAsyncEncryptionAvailable()`; on Linux `basic_text` or `unknown` → `unavailable`
  (fail closed). macOS Keychain and Windows DPAPI are accepted.
- **Passphrase wrap** (headless, or desktop when `unavailable`, or by choice): KEK =
  `scrypt(passphrase NFC, salt 16 B, N=2^17, r=8, p=1, 32 B, { maxmem: 256 MiB })` (≈ 128 MiB,
  ≈ 0.5 s), computed off the main thread because it blocks (the async `crypto.scrypt`, which runs on
  libuv's worker pool, is that worker thread); `maxmem` is set explicitly because
  Node's default (32 MiB) is below what these parameters need. The data key is sealed with
  AES-256-GCM under the KEK. Passphrases are ≥ 12 characters (`vault.weak_passphrase`). Unlock
  attempts: 5 free, then a delay of 30 s doubling to 15 min (`rpc.rate_limited`). The counter is the
  `kernel_meta` key `vault.unlockAttempts` `{ failures, nextAllowedAt }` (L02 §2.2), written with
  each failure and cleared by a successful unlock, so a restart does not reset the delay.
- **No key-file wrap for a Core's own vault.** The desktop and a headless `koda-core` never store
  their data key under a key file: the desktop uses the OS key store or a passphrase, a headless
  Core the passphrase. A host Core receives provider and tool credentials per run and holds them in
  memory only (L24b §5.10) — except the host vault of §5.1.1, the one key-file wrap Koda has.
- **Per-secret AEAD**: AES-256-GCM (`node:crypto`), random 12-byte nonce per encryption, AAD =
  `koda-secret-v1|<secret id>|<key id>|<kind>` so ciphertexts cannot be moved between rows or kinds.
  Values ≤ 64 KiB (`secret.too_large`). `check_value` = AEAD of `"koda-vault-check"` under the data
  key; a wrong unwrap fails it instead of producing garbage. A row whose AEAD fails under its own
  key while the vault is `unlocked` (a damaged or moved ciphertext) is set to
  `status = 'unreadable'` at that read, emits `secret.updated`, and is shown like an orphaned row
  ("needs re-entry"); writing a new value returns it to `ok` (storage-secrets #19).
- **Bound values** (adv-m3 round 2 tools N7): a value another module must keep exactly but never
  store in the clear — the exact arguments of a tool call kept for `run_again`, Retry and a
  resumed approval (L08 §5.6 "Replay") — is sealed with AES-256-GCM under the active data key,
  `nonce ‖ ciphertext ‖ tag` with AAD `koda-bound-v1|<purpose>|<owner id>|<key id>` (purpose
  `tool-call-args`, owner the step id), so it cannot be moved to another call. It is sealed and
  opened only while the vault is `unlocked`; locked, the replay is refused `vault.locked`; a key no
  longer held (vault reset, a finished re-key) or a damaged value is refused `vault.unreadable`.
- **Artifact locations.** Use the bound-value sealer with purpose `artifact-location-v1`,
  owner the artifact id and the SHA-256 digest of the L14 location tuple. Neither the proof
  nor the binding can substitute for a current path check. Loss of the key or a locked vault
  prevents use of this exception. A new scan may sign a file in a currently authorised output.
- **Row-MAC key**: `HKDF-SHA256(dataKey, salt = instance.id, info = "koda-row-mac-v1")`, derived at
  unlock, held in memory only (§5.14).
- **No dependence on a code signature** (R31): the database, the wrapped key and the recovery wrap
  do not depend on the app's signature. Only the OS keychain item that `safeStorage` uses on macOS
  is tied to the app that created it; §5.2 gives the recovery path when a new build cannot read it.
- Everything else in the DB and blobs is plaintext at rest (L02 §7).

#### 5.1.1 Host vault under a key file (R62, opt-in)

A remote-core host whose user turned on "Run on its own" (L24b §5.33) must run automations while
the desktop is off, so nobody is there to type a passphrase or answer a keychain prompt, and a
headless Linux or Windows server usually has no unlocked key store for a service. Koda therefore
offers, for that case only, a vault wrapped by a key file. L24b §5.33.3 owns the protocol (what is
pushed, scopes, deletion); this section owns the cryptography and the threat statement.

- **Key file.** `~/.koda/n/<ns>/vault.key`: the bytes `koda-hv1` ‖ `key_id` (16 random bytes) ‖
  key (32 bytes from `crypto.randomBytes`), created by the host Core with `O_CREAT | O_EXCL` and
  mode 0600 inside the 0700 namespace directory (Windows: a DACL granting only the host user and
  SYSTEM, inheritance off), then `fsync` of the file and of the directory. Never sent over the link,
  never in the database, a log, an event, a backup or a crash report. At every load the Core checks
  owner, mode (or DACL) and that it is a regular file, not a link; any other state fails with
  `vault.key_file_insecure` and the host vault stays locked (runs of installed automations are
  held `credentials`, L00 §5) until the user re-enables autonomy, which creates a fresh key and
  has the desktop re-establish the credentials (L24b §5.33.3). While locked this way the host
  refuses every `hostlink.vault.put` with `vault.key_file_insecure` and stores nothing under the
  key that failed its check; the refusal is recorded on that item (`put_owed`) and does not drop
  the link (hosts-b #5, L24b §5.28); the puts are sent after the re-enable.
- **Entries.** `host_vault` rows hold `key_id` and `AES-256-GCM(key, value)` with a random 12-byte
  nonce and AAD = `koda-host-vault-v1|<ns>|<ref>|<kind>|<key_id>`, so entries cannot be moved
  between refs, kinds, namespaces or keys. The host database's `kernel_meta` key
  `hostVault.currentKeyId` names the key every entry is expected under. Values are primed into the
  host Core's redactor at load like any secret (§5.6).
- **Scope.** A credential is handed to a run only if the run's installed automation id is in the
  entry's scope (L24b §5.33.3). Each run writes one audit row `host.vault_used` on the host for a
  set of entries that it opens, with the references and never a value; the row is synced back.
- **What it protects and what it does not.** Protected: the credentials against other non-admin
  users of the host, against a copy of the database or a backup without the key file, and against
  being moved to another ref. Not protected: anyone who runs code as the host user or as an
  administrator/root can read the key file and decrypt every entry; a disk image taken with the key
  file decrypts it. This is the trust Koda already places in that account when it runs agents
  there. The user accepts it in the opt-in dialog (`hosts.autonomy.risk`, L24b §5.33.1), which says
  it in plain words: "The credentials of these automations will be stored on <host>, encrypted with
  a key file only your user account there can read. Anyone who controls that account, or an
  administrator of that computer, can use them." Mitigations offered in the same dialog: scope each
  credential to the automations that need it; prefer per-host API keys revocable at the vendor; the
  offline limit (L24b §5.26) stops the host on its own.
- **Removal.** Disabling autonomy, `hosts.forget` and `hosts.archive` delete the `host_vault` rows
  and overwrite and unlink the key file (L24b §5.33.3, §5.23); a host that is unreachable then gets
  it as owed work, and the desktop shows "credentials still stored on <host>" until acknowledged.
- **Rotation (crash-safe, core4#15).** `hostlink.autonomy.set { rotateKey: true }` (L24b §5.33.3)
  runs three steps, each durable before the next: (1) write the new key to `vault.key.next`
  (`O_CREAT | O_EXCL`, 0600 or the DACL above, `fsync` file and directory); (2) one transaction
  re-encrypts every entry under the new key with its `key_id` and sets `hostVault.currentKeyId`;
  (3) rename `vault.key.next` over `vault.key` and `fsync` the directory. **Load** reads
  `vault.key` and, when present, `vault.key.next` (both pass the file checks) and decrypts each
  entry with the key whose `key_id` it carries. A crash after (1) leaves entries under the old key
  and `currentKeyId` old: load deletes `vault.key.next`. A crash after (2) leaves entries and
  `currentKeyId` new and the new key only in `.next`: load finishes step 3. So every crash point
  boots readable.
- **Key mismatch** (a key file lost or replaced, a host database restored from a backup taken under
  another key, a crash the steps above cannot explain). An entry that fails GCM authentication
  under every key file present gives `vault.host_key_mismatch`: the host Core deletes that entry,
  holds runs that need it `credentials`, and records an owed `vault.host_key_mismatch { refs }`
  report that the desktop receives in the reconnect sequence (L24b §5.28). The desktop then
  re-establishes each listed ref without asking the user: credentials it holds itself (provider and
  MCP secrets, integration tokens of accounts not authorised for the host) are pushed again with
  `hostlink.vault.put`; a host OAuth grant (L16 §5.11, which the desktop does not hold) becomes
  `needs_reauthorize` with an inbox item. Until then the host card shows "Credentials need to be
  sent again to <host>" and the next link does it.

### 5.2 Recovery, backup, re-key

- **Recovery passphrase** (optional; Settings → Privacy & data): the same data key is also wrapped
  by a scrypt KEK into `recovery_wrapped_key`. Losing the OS keychain (new machine, reinstalled OS,
  a build with a different signature) is recoverable only with it. On the unsigned release track
  (R31, L29 §5.4) the macOS vault setup asks for a recovery passphrase; skipping it requires ticking
  "I understand I may need to re-enter keys after an update".
- **Signature change on macOS** (unsigned or ad-hoc builds, or a move between signed and unsigned):
  when a new build unwraps the key, macOS may ask the user whether the app may use its stored key.
  If the user allows, unwrap succeeds and nothing else happens. If the user denies, or the unwrap
  fails, the vault goes `unreadable` and the screen offers, in order: **Try again** (re-asks the OS,
  `vault.unlock { retryKeychain }`), **Enter recovery passphrase** (if set; re-wraps with the
  current build), **Reset vault**. Windows DPAPI and Linux secret services are bound to the user
  account, not to the app signature.
- **Unreadable flow** (screen key `vault.unreadable`): explains that secrets were encrypted for
  another machine, account or app build; offers the options above. Reset creates a new key, marks
  every `secrets` row `orphaned` (`ciphertext` set to a zero-length blob and `key_id` moved to the
  new key, since both columns are `NOT NULL`; label and owner kept) so Providers,
  Integrations, MCP and Hosts list exactly what to re-enter, and returns the rows of §5.14 to their
  defaults (never re-signs them as they stand; §5.14 lifecycle).
- **Forgotten passphrase**: from `locked`, **Reset vault** (native confirm) does the same (§4.1).
- **Backup**: daily/pre-migrate backups (L02 §5.8) include `secrets` and `vault_keys`; restoring on
  the same machine and OS account works with no extra step. Exports never include them, not even in
  free pages (L02 §5.10).
- **Re-key** (`vault.rekey`, Settings → Privacy & data "Rotate vault key"; storage-secrets #5): new
  data key. The first transaction writes the new `vault_keys` row with its wrap and, when a
  recovery wrap exists, its recovery wrap: in passphrase mode the new key is sealed under a KEK
  derived from `passphrase` (required; a wrong one fails `vault.wrong_passphrase` and nothing
  changes), and the recovery wrap under `recoveryPassphrase` (required when the active key has a
  recovery wrap). The dialog offers the alternative `{ dropRecovery: true }`, which states that
  recovery is being removed (key `vault.rekey.drop_recovery`) and leaves `recoverySet` false. The
  same transaction signs `guardrail_state` under the new key and re-seals the local anchor of
  §5.14. The Keychain anchor needs no update because the state hash and epoch stay unchanged.
  Before activation, run the ordinary integrity check and repair. An unconfirmed anchor fails
  `vault.locked` with `reason: 'anchor_unavailable'`. The covered-write mutex then protects
  activation, migration and retirement. Each transaction processes up to 200 secrets and covered
  rows in total. Re-check every covered row's MAC and version against the verified key set
  inside its batch and sign the same canonical bytes at the same version. Each secret records
  its `key_id` and each MAC records its signer, so a crash leaves a readable mix. Only after no
  row references the old key does the Core retire it and emit the audit event. The `rewrapped`
  count includes successfully re-encrypted secrets only.
- **Change passphrase, switch method** (`vault.setup` from `unlocked`): the current data key is
  re-wrapped under the given method or passphrase in one transaction; no new key, the recovery wrap
  is unchanged. This is the desktop counterpart of `koda-core vault change-passphrase` (L01 §5.13).

### 5.3 References, kinds, masking, reveal

- Modules store `secret_id` / `SecretRef`, never values. Values are decrypted only at the point of
  use through `secrets.resolve` (HTTP header injection in the provider adapter, child env for an MCP
  server, SSH auth, browser fill) and are not kept in long-lived objects.
- Kinds and their owners:

| Kind                           | Typical owner (`owner_kind`)   | Revealable | Notes                                                                                                                                                                         |
| ------------------------------ | ------------------------------ | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `api-key`                      | `provider`, `account`, `agent` | yes        | hint shown                                                                                                                                                                    |
| `oauth-token`, `oauth-refresh` | `account`, `mcp`               | no         |                                                                                                                                                                               |
| `password`                     | `host`, `account`, `agent`     | yes        |                                                                                                                                                                               |
| `login`                        | `agent`, `workspace`           | no         | JSON `{ username, password, totpSeed? }`; `allowed_origins` required (L23 §5.9); "Allow on hosts" switch below                                                                |
| `token`                        | `computer`                     | no         | opaque device or portal tokens Koda keeps for an OS service, e.g. the Wayland RemoteDesktop restore token (L23 §5.4), owner id `wayland-portal`; one entry, replaced in place |
| `ssh-key`, `ssh-passphrase`    | `host`                         | no / yes   | L24b                                                                                                                                                                          |
| `env`                          | `mcp`                          | yes        | MCP env values; hint shown                                                                                                                                                    |
| `webhook-secret`               | `automation`                   | yes        | L18                                                                                                                                                                           |
| `link-token`                   | `host`                         | no         | desktop ⇄ host link token (L24b)                                                                                                                                              |
| `generic`                      | `remote`, `workspace`          | no         | e.g. L24 §2.5 keys (`remote.core_static_key`, `remote.tls_key`, `remote.vapid_private_key`, `remote.relay_room_key`)                                                          |

- `McpServer.env` becomes `{ key: string } & ({ kind: 'plain', value: string } | { kind: 'secret',
ref: SecretRef, hint: string | null })[]`. New entries default to `secret` when the key matches
  `/(TOKEN|KEY|SECRET|PASS|PASSWORD|AUTH|CREDENTIAL|COOKIE)/i`, else `plain`; the UI never shows a
  secret value back (write-only: "Replace" only).
- **Hint**: for `api-key` and `env` only: a recognised non-secret prefix (`sk-ant-`, `sk-proj-`,
  `sk-or-`, `sk-`, `xai-`, `gsk_`, `AIza`, `ghp_`, `glpat-`) plus the last 4 characters, rendered
  `sk-ant-…4f2a` (`Provider.maskedKey`). Values shorter than 16 characters get no hint.
- **Reveal/copy**: only rows with `revealable = 1` (the kinds marked yes above, entered by the
  user). OAuth tokens, refresh tokens, logins, SSH keys and link tokens are never revealable. Rules:
  principal `local-desktop` only (never remote, never `agent:`), native confirm, 5 per minute, audit
  event. The UI hides a revealed value after 30 s; `secrets.copy` makes main write the clipboard and
  clear it after 60 s if it still holds the value.
- **Reading the clipboard.** Only the Core asks for it, only through main (`os.clipboardMatch`) and only
  for the credential of an integration whose page the person has just opened from Koda (L16 §5.1.1). Main
  answers nothing but a text that matches the shape of that credential as a whole. The renderer keeps
  no permission to read it (§5.12), and a secret taken this way goes into a submitted Secure Form.
- **Allow on hosts** (`login` entries only; L23 §5.11, L24b §5.20). A `login` entry is used by
  host browsers only when its `allow_on_hosts` flag is on. The switch is set by
  `secrets.setAllowOnHosts`, local-only (never from a device, never by an agent), and turning it
  on first shows the risk text `computer.vault_on_host_risk` ("A host that is compromised can keep
  this password. Turn this on only for hosts you control.") through `os.confirm`. With it off, a
  host run's `browser_fill_secret` fails `computer.secret_not_on_host` (L23). With it on, the fill
  follows one protocol (R79, edge4#5; L24b §5.20 owns the protocol and §3.2 the procedure, L23 §5.9
  and §5.11 the fill rule and the approval card; restated here for the vault's side):
  1. the host Core can only **request** a fill, with `home.vault.requestFill { rootRunId, runId,
callId, secretRef, origin, frameOrigin, fields }`; it never asks for a credential any other way;
  2. the desktop runs the link check (the bundle's `home_grants` name `secretRef`), checks that the
     entry is `login` with `allow_on_hosts = 1` and that `frameOrigin` matches the entry's origins by
     L23 §5.9's rule (else `{ status: 'denied', code: 'browser.credential_origin_mismatch' }`,
     audited);
  3. the desktop's L09 gives `ask` for every fill (L23 §5.9); the approval is created **on the
     desktop** (not a proxied host approval) and shows the host and the origin the desktop checked;
  4. on Allow, the desktop sends one value per requested field through `hostlink.runs.credentials`
     (`kind: 'vault-fill'`, `fillCallId`, valid 30 s): `username` or `password` as stored, and for
     `totp` the **current code** computed on the desktop, never the seed; it answers
     `{ status: 'filled_sent' }`;
  5. the host keeps the values in memory, primed into its redactor for that page until the page
     closes or navigates to another origin (L23 §5.9), then zeroes them; the desktop primes its own
     redactor with the same values for 24 h, because the host does not say when the page closed. A
     snapshot of the page stays on the host and reads `[filled:<field>]` there; the mirror has neither
     its text nor the value (R5048). Link down, or an entry without the switch → the tool fails
     `computer.secret_not_on_host` with the take-over offer (L23 §5.11); fills are never deferred.
     Changing the switch writes `secret.updated` (audit) with `{ allowOnHosts }`. Default off; a vault
     reset orphans the entry and clears it, and so does an entry that stops being a `login`. Turning it
     off asks nothing and counts at once, also for a question that waits (R5044).
- **`token` entries** (`owner_kind = 'computer'`, one per purpose, `owner_id` = the purpose key,
  e.g. `wayland-portal`). L23 writes the RemoteDesktop portal's restore token here after the
  compositor's consent and reads it at the next session start; a token the portal rejects is
  replaced on the next consent; deleting it (`secrets.deleteOwned('computer', 'wayland-portal')`)
  makes the next session ask the compositor again. Not revealable; never sent to a model, a device
  or a host.
- When an owner is removed or an account is disconnected, the owner calls
  `secrets.deleteOwned(ownerKind, ownerId)` in the same transaction (L04, L15, L16, L18 webhook secrets, L24b).

### 5.4 Secure Form and destination binding

PostgreSQL uses the explicit origin `postgresql://host:port` including the default port
and brackets around IPv6 literals. Only the unclaimed UI form is opened to discover that
destination. Adoption binds the vault reference to the account and exact origin in the
same transaction as the signed transport row (L16 §5.12).

Two kinds of form share the table, the block and `secrets.submitRequested`.

**Agent forms** (`origin = 'agent'`, core#15):

1. The tool `request_secret { name, purpose, host }` (L08) requires `host` (an origin, or a bare
   host meaning `https://<host>`; an `http:` origin only for a loopback host — `localhost`,
   `127.0.0.1`, `[::1]` — so a secret is never bound to a cleartext destination off this machine,
   adv-m3 tools #25). It is refused with `secret.request_tainted` when the run is
   tainted (L09). Otherwise it creates a `secure_forms` row with `run_id`, `agent_id` and
   `target_origins = [host]`, and a session event that renders a `form` block whose fields have
   `kind: 'secret'` and whose id is the `sfm_` id (L06 §5.11, L08). In the same transaction
   the run enters `waiting_input`, releasing its slot and suspending the running clock.
   A submission, dismissal or expiry settles the wait under L06 rows 9, 10 and 12b. A paused
   run with an open form resumes the same wait. Steer, Stop and crash recovery cancel pending
   agent forms alongside other requests of that run (L06 rows 16, 17 and 35). UI forms are
   independent of run state.
2. The form shows the requesting agent, the run, the target origin in plain text, and the agent's
   purpose labelled as the agent's words. L23 uses the same flow for `login` entries: the tool
   result is `{ credentialId, label, origins }` and never a value.
3. The renderer renders `secret` fields as masked inputs with `autocomplete="off"` and does not
   keep values in any store; on submit it calls `secrets.submitRequested` and clears the inputs.
4. The Core writes each value as a secret owned by `agent:<agent_id>` with
   `requested_by_agent = agent_id` and `allowed_origins = target_origins`, sets `result_refs` and
   marks the form claimed (`claimed_by = agent:<agent_id>`), all in the transaction of
   `secrets.submitRequested` itself: the value is never stored unowned, and nothing outside
   `core/secrets` writes `secrets` or `secure_forms` (the tool opens the form through the
   `AgentForms` port, `open` in its own transaction and `wait`, which only reads; M3 integration,
   R117). It resumes the run with a tool result containing only `{ [field]: SecretRef }`. The
   form block carries `targetOrigin` and `requestingAgentId` for item 2. The transcript shows
   the labels and "Saved to the vault" (key `chat.secure_form_saved`).
5. Every use goes through `secrets.resolve`: the ref is usable only in runs of `requested_by_agent`
   (else `secret.wrong_agent`), and only towards an origin in `allowed_origins`, compared as exact
   scheme + host + port (`*.` wildcard only if the user typed it) against the origin the consumer is
   about to send to: the request URL for HTTP tools, the field's frame origin for browser fill (L23).
   A mismatch fails `secret.origin_mismatch` and writes an audit event; nothing is sent.

A one-use deployment value is an exception to steps 4 and 5 (R3331,
ADR 0163). Core asks again for each Vercel environment change and shows
the exact destination and requester. Only the active invocation can take
the answer. The desktop receives an empty reference map. The vault and
transcript never receive the value. Dismissal, expiry, revocation and
restart leave no reusable answer.

**UI forms** (`origin = 'ui'`): owner screens that need a credential (Providers add/test key, L04
`secretFormId`; Integrations connect, L16 `startConnect`; host passphrase or password, L24b;
webhook secret, L18) call `secrets.createForm`, render the same Secure Form, submit with
`secrets.submitRequested`, then pass the `requestId` as `secretFormId` to the owner command, which
calls `secrets.claimForm` to set the owner in its own transaction. Non-secret fields of those flows
(client id, base URL) travel in the owner command's input. Unclaimed refs are deleted when the form
expires.

**Questions** (R4630): a server may ask something while a person waits, such as the code of an SSH
login (L24b §5.2). The Core opens a UI form for the window of that person. Its answer passes through
memory to the one who asked and is never a secret of the vault, so a locked vault does not stop it.
The form is marked in its row, and a submit after a restart is refused and writes nothing.

For both kinds: values never enter `session_events`, `events`, approvals, logs, crash files or the
model context. Agents cannot read a secret's value back through any tool. `secret://` refs passed as
tool arguments are resolved only by tools whose `ToolSpec` declares `acceptsSecretRefs` (defined in
L08 §3), and only into headers, env or fields of the bound target, never into output.

### 5.5 Child process environment

R2392. Only the Copilot handshake uses the dedicated `copilot-rpc` row.
The supervisor creates a fresh `COPILOT_CONNECTION_TOKEN` for the child.
A runtime process may receive only the CLI base and home variables plus
the keys reviewed for this particular launch. An ACP declaration cannot
reserve a system name or supply the Copilot handshake. The declaration
travels to the process check as names only and expires with the request.

The main process and Core share the base and platform names in
`src/contracts/security/child-env.ts`. This is the only environment list (core#16).
L05, L08, L15, L20 and L24b reference it. Every spawn
(L01 §5.11) gets an environment **built from nothing**:

| Group                | Variables passed when present in the Core's env                                                                                                                                                                   |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Base (all platforms) | `PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `LANG`, `LC_*`, `TERM`, `COLORTERM`, `TZ`, `TMPDIR`, `TMP`, `TEMP`, `NO_COLOR`, `FORCE_COLOR`, `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY` (and lowercase forms)          |
| Windows              | `SystemRoot`, `SystemDrive`, `ComSpec`, `PATHEXT`, `WINDIR`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `ProgramFiles`, `ProgramFiles(x86)`, `ProgramData`, `PROCESSOR_ARCHITECTURE`, `NUMBER_OF_PROCESSORS`, `OS` |
| Linux                | `XDG_RUNTIME_DIR`, `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_CACHE_HOME`, `DISPLAY`, `WAYLAND_DISPLAY`                                                                                                             |
| macOS                | `__CF_USER_TEXT_ENCODING`                                                                                                                                                                                         |

Desktop main starts its trusted Core with only the base and current platform groups. It accepts
the standard locale categories `LC_ALL`, `LC_CTYPE`, `LC_COLLATE`, `LC_MESSAGES`, `LC_MONETARY`,
`LC_NUMERIC`, `LC_TIME`, `LC_PAPER`, `LC_NAME`, `LC_ADDRESS`, `LC_TELEPHONE`, `LC_MEASUREMENT` and
`LC_IDENTIFICATION`. Windows names are matched without regard to ASCII case and passed once with
the spelling above, preferring the uppercase proxy aliases. Data directory and build ID travel by
argument. Only test builds may also pass `KODA_TEST_PROVIDER_BASE`, `KODA_FAULTS` and the macOS
fixture home (`CFFIXED_USER_HOME`). These inputs are excluded from every child environment listed
below.

On Linux main also passes `XAUTHORITY` to the Core in every build (R4499). It is the path of the file
that signs a window in to the X server, not its content. The Core takes it out of its own environment
at boot and gives it only to a headed browser (L23 §5.1), which cannot open a window without it when
the file is not `~/.Xauthority`. The value has to be an absolute path. A headless browser gets neither
`XAUTHORITY` nor `DISPLAY` nor `WAYLAND_DISPLAY`. No shell, MCP server or CLI runtime gets
`XAUTHORITY`.

For the POSIX lock-holder check, main starts `ps` with just `PATH=/usr/bin:/bin`, `LC_ALL=C` and
the parent's `TZ` if present, so start time is parsed in the same timezone (L01 §5.1).

The trusted Core needs the original proxy settings to authenticate its own tunnels (§5.11).
Main never logs them. The Core strips inherited proxy userinfo when it builds the environments
below and primes the redactor with the removed value (core#16).

The dedicated headless and utility processes consume network and test configuration at
startup. Before opening any module, they limit their own environment to the same base
and platform groups with the standard locale categories above. This covers helpers
started inside external libraries that inherit the process environment. Only network
ports retain the proxy URL with userinfo. The cleanup runs inside those dedicated
processes, never in the desktop main process or in an embedded caller.

Additions per consumer:

| Consumer                                                                 | Adds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agent shell/PTY tool (L08, L20)                                          | `TMPDIR`, `TMP`, `TEMP` = the run temp dir (L02 §5.1; the only definition); `PWD`; `TERM=xterm-256color`; `PAGER=cat`, `GIT_PAGER=cat`, `GIT_TERMINAL_PROMPT=0`; `KODA_AGENT`, `KODA_RUN` (ids only); the agent's declared plain env vars (L10); on an SSH host, the host's plain variables (L24b `hosts.env`); for a sandboxed command, the per-worktree cache variables of L09 §5.10 (`npm_config_cache`, `PIP_CACHE_DIR`, `GOMODCACHE`, `CARGO_HOME`, `GRADLE_USER_HOME`, `YARN_CACHE_FOLDER`, `PNPM_STORE_DIR`, `MAVEN_OPTS`). **No secrets**: a command that needs a credential uses `request_secret` and a tool that accepts refs                                                                                                                                                                                                  |
| User terminal (L20, opened by the user)                                  | base + `TERM=xterm-256color`; nothing agent-specific                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Sign-in terminal (L05 `runtimes.signIn`, L20 `terminals.spawnForSignIn`) | base + `TERM=xterm-256color` + the runtime configuration directory or the isolated home in L05 §5.5. Only a Windows child may override USERPROFILE, APPDATA and LOCALAPPDATA. No agent variables (R2367)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| git, any Koda-initiated call (L08, L20)                                  | `GIT_TERMINAL_PROMPT=0`, `GIT_CONFIG_NOSYSTEM=1`, `GIT_PAGER=cat`, `GIT_EDITOR=:`, `GIT_ASKPASS=`, `SSH_ASKPASS=` and `GIT_PROXY_COMMAND=` (each set to the empty string, not merely absent), `GIT_SSH_COMMAND` only as L08 §5.12's constant for SSH remotes, author/committer vars from the Git profile, a Core-owned absolute `GIT_INDEX_FILE` only for the checkpoint command and `GIT_LFS_SKIP_SMUDGE=1` to prevent implicit transfers (omitted for the working-tree commands of L20 §5.22, which reach no LFS server), the credential helper of L20 §5.6 with a per-call directory; plus the reader settings below; the neutralising `-c` options (`core.askPass=` among them) and the list of configuration keys that run a program or redirect transport are L08 §5.12's (core#5, core-runtimes-tools #1, code-remote-release #1) |
| git `fetch`/`push`/`clone` to an SSH remote                              | plus `SSH_AUTH_SOCK` and `GIT_SSH_COMMAND="ssh -o BatchMode=yes"`, so a missing key fails at once (`git.ssh_auth_failed`, L20) instead of waiting for a prompt (edge#15)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `ssh` of the user, for a host set to it (L24b §5.2)                      | plus `SSH_AUTH_SOCK`, `DISPLAY`, and only on the process that signs in `SSH_ASKPASS` = Koda's own program of that connection and `SSH_ASKPASS_REQUIRE=force`; values of the user's environment for these two are never passed on                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| git `commit` with signing                                                | SSH signing: plus `SSH_AUTH_SOCK`; GPG signing: plus `GNUPGHOME` (when set) and `GPG_TTY` (L20)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| MCP stdio server (L15)                                                   | `TMPDIR`, `TMP`, `TEMP` = `<MCP root>/tmp/<server_id>/` (L15 §2.4); for a server on a managed runtime, `UV_PYTHON_INSTALL_DIR` and `UV_CACHE_DIR` (L15 §5.17); the server's own `env` entries, secrets dereferenced at spawn through `secrets.resolveForSpawn` (values primed into the redactor for that child)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Agent CLI runtime (L05)                                                  | the same configuration directory or isolated home as sign-in (R2367) pointing into `runtimes/<runtime>/<crd_id>/` (L02 §5.1); the `koda` bridge token by file path, never in argv                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Browser driver (L23)                                                     | base + `PLAYWRIGHT_BROWSERS_PATH` = `<data dir>/ms-playwright` (L02 §5.1, L23 §5.1)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| The user's Tailscale (L24 §5.1)                                          | only `PATH`, `LC_ALL`, `HOME`, `USER`, `LOGNAME`, `TMPDIR`, `TERM=dumb` and `TAILSCALE_BE_CLI=true`, without which the app on macOS opens its window and answers nothing (ADR 0214)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

For read-only repository ingestion the Core sets `GIT_CONFIG_GLOBAL` to an empty private file,
`GIT_CEILING_DIRECTORIES` to the discovery boundary, `GIT_OPTIONAL_LOCKS=0` and
`GIT_NO_LAZY_FETCH=1`. It sets `GIT_ALLOW_PROTOCOL=https` for authorized HTTPS transfers and the
empty string for local calls. None of these values comes from a repository or the parent environment.

`SSH_AUTH_SOCK` is never given to the agent shell tool or to CLI runtimes. A desktop fetch
while a project run waits for shell approval cannot extend that shell's environment.
The [sandbox adapter](https://github.com/anthropic-experimental/sandbox-runtime/blob/v0.0.83/src/sandbox/sandbox-utils.ts#L857-L873)
sets SSH proxy variables after the outer environment is filtered. Before invoking
the confined child, clear both `GIT_SSH_COMMAND` and `SRT_SSH_PROXY_COMMAND`.
Only a Git transport explicitly authorized for SSH keeps the proxy with batch mode
first ([Git command selection](https://git-scm.com/docs/git#Documentation/git.txt-codeGITSSHCOMMANDcode),
R3282). SSH commit signing can still use its expressly granted socket. The Core never passes
`KODA_*` (except the two agent IDs above), `ELECTRON_*`, `NODE_OPTIONS`, `NODE_PATH`, `LD_PRELOAD` or
`DYLD_*` to its children, even if a user or server config names them. A user-declared shell env var
whose name matches the secret pattern of §5.3 is refused with `env.secret_name` (use an MCP or
integration instead). This is the primary control against `env` dumping secrets into a transcript.
Redaction (§5.6) is a second, best-effort layer.
The arguments of a batch file on Windows are on its line, as those of any program are (L15 §5.1,
R5353). No variable of Koda carries them.

A variable of a `shell` call never changes which program runs: `PATH`, `LD_*`, `GIT_*` other than
author and committer, `BASH_ENV` and similar names are left out, like the names that are never
passed (R4971). A command can set them in its own line, where the guardrails read it.

A static test (storage-secrets #18) collects every environment variable name that a spawn in
`src/core` sets and fails when a name is in neither the base groups nor a consumer row above.

### 5.6 Redaction

- Policy evaluates the validated command, paths and URLs in memory. Before limiting a display
  field's length, the Core redacts the whole value. This applies to tool targets and approval
  details on the first decision and each Retry. If a target or proposed rule contains protected
  text, a card or explanation cannot offer to save the rule (L09 §5.8).
- Log lines, `events.payload`, `KodaError.detail`, crash files and diagnostics pass through the
  redactor before writing. Tool outputs pass through it before they are persisted or sent to a
  model (L08 §5.3 step 7); derived labels shown in the UI (L22 port labels) too. Output that is
  shown before it is persisted passes through it in **streaming mode** (`redactor.stream`, §3.1;
  core-runtimes-tools #11): the live `tool.output` deltas sent to clients (paired devices
  included), the writes to a background shell job's ring file and the `shellJobs.output` chunks
  (L08 §3.3, §5.6). Streaming mode carries the last `maxSecretLength − 1` characters of a chunk
  over to the next, so a value split across chunk boundaries is still replaced. It also holds back,
  from where it starts, a layer-2 secret that may still be growing — an open `-----BEGIN …` block
  with no END yet, an `Authorization` header on the last line, a token run reaching the chunk end
  that holds a known prefix (`eyJ`, `ghp_`, `sk-`, …) — up to 16 KiB (adv-m3 tools #17), so a long
  JWT or a PEM block split across chunks is replaced in the deltas and the ring file too.
- Layer 1, exact values: an Aho-Corasick automaton over secret values of ≥ 8 characters (and their
  base64, URL-encoded and JSON forms, because arguments and results are checked as the text of JSON,
  where a quote, a backslash or a line break looks different, R5728); matches become `[secret:<label>]`. A `login` entry primes
  `password` and `totpSeed` as two separate values, never the JSON text and never `username`
  (storage-secrets #22). At unlock the Core decrypts, on
  a worker, every `ok` secret up to 5 000 (most recently used first) and primes the automaton with
  it, so a secret echoed before its first use in this process is still caught (core#38). Values
  are held only inside the automaton. Scoped primes (`redactor.prime`) add values for one browser
  page or one child process and are released with it (L23, L15).
- When only presence matters, stop at the first exact match (R3334). A repetitive attachment
  must not allocate one record per occurrence just to reject the file. If an exact match is
  absent, check the patterns below. Redaction and streaming still find every match.
- Layer 2, patterns: PEM private-key blocks, `Authorization:` header values, URL userinfo,
  `sk-…`, `ghp_…`, `github_pat_…`, `glpat-…`, `xox[abprs]-…`, `AKIA[0-9A-Z]{16}`, JWT-shaped tokens;
  replaced with `[redacted:<pattern>]`.
- Structured values (`redactor.redactValue`: log fields, event payloads) have every string and
  every object key redacted; a subtree nested deeper than 8 levels is replaced by `[truncated]`,
  never passed through unredacted.
- Declared limits: redaction cannot catch transformed secrets (split, reversed, encrypted), nor
  values of secrets beyond the 5 000 primed at unlock until they are used. It is not a boundary;
  §5.4, §5.5, L09 §5.9 and L09 egress controls are.
- Lint rule `koda/no-secret-logging` forbids passing variables named or typed as secret values to
  the logger; a test scans logs and events after the integration suite for every fixture secret.

### 5.7 File access

The file denylist, the path-check algorithm (realpath, handle-path verification, atomic rename,
hard links replaced by rename) and their error codes are owned by L09 §5.9 (core#17). Every
file-touching tool, artifact writer, upload reader and knowledge ingester uses that checker (L08,
L13, L14). This document keeps the threats (T1, T13, T14) and two rules the checker relies on:

- the denylist covers the whole Koda data dir and other Koda data dirs (`Koda Dev`, `koda-core`),
  which is why the run temp dir lives outside it (L02 §5.1);
- `.env*` files inside a trusted project are not denied; reading them is a sensitive read for L09.

### 5.8 Electron hardening

| Area                                                    | Setting                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Global                                                  | `app.enableSandbox()`; `app.setAsDefaultProtocolClient('koda')` for deep links only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `webPreferences` (every window)                         | `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `nodeIntegrationInSubFrames: false`, `webSecurity: true`, `allowRunningInsecureContent: false`, `experimentalFeatures: false`, `navigateOnDragDrop: false`, `safeDialogs: true`, `webviewTag: false`, `devTools: !app.isPackaged \|\| process.env.KODA_DEVTOOLS === '1'`                                                                                                                                                                                                                                                                          |
| Renderer origin                                         | `app://koda/index.html` (production); `ELECTRON_RENDERER_URL` only when unpackaged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Navigation                                              | `will-navigate`, `will-redirect`, `will-frame-navigate`: `preventDefault` unless the target is `app://koda/` (or the dev server origin when unpackaged), or the first navigation of a frame to its registered `koda-frame://<id>/` or `koda-artifact://<token>/` URL (storage-secrets #15); every later frame navigation is prevented (§5.10). The main window compares canonical origins, including the custom `app:` origin. A subframe needs the current window client and a live registration                                                                                                                      |
| New windows                                             | `setWindowOpenHandler` → always `{ action: 'deny' }`; a URL that passes the external-URL allow-list of §5.12 for a user-clicked link (`https:`, `http:`, `mailto:`) goes to `shell.openExternal` after WHATWG parsing; other schemes dropped                                                                                                                                                                                                                                                                                                                                                                           |
| Deep links                                              | `koda://<route>` from the OS (second-instance argv) and in rendered content are matched against an allow-list of route prefixes registered by owners (`chat/` L06, `knowledge/` L13, `session` L06); a match navigates the renderer, anything else is dropped; a deep link never runs a command                                                                                                                                                                                                                                                                                                                        |
| Webviews                                                | `will-attach-webview` → `preventDefault`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Permissions                                             | `setPermissionRequestHandler`: allow `clipboard-sanitized-write` for the main renderer frame (including the unpackaged dev server); allow `media` only for `mediaTypes = ['audio']` from the top frame of `app://koda` (voice input); deny everything else, including Chromium fullscreen (native window controls are separate). `setPermissionCheckHandler` mirrors it. `setDevicePermissionHandler` → false. `setDisplayMediaRequestHandler` → deny (computer use captures in main, L23)                                                                                                                             |
| Renderer session                                        | every UI window keeps `defaultSession` for compatibility with the existing renderer's local storage (ADR 0019). The custom protocols of §5.9 and every handler in this table are registered there. Main reads verified bundle paths through the separate in-memory `koda-main` session. Main's own network requests (updater, crash upload, L29) use a separate session with the system proxy                                                                                                                                                                                                                          |
| Egress                                                  | `webRequest.onBeforeRequest` of the renderer session cancels every request whose scheme is not `app`, `koda-blob`, `koda-img`, `koda-frame`, `koda-artifact`, `data`, `blob`, `devtools` (plus the configured dev origin and its matching WebSocket origin when unpackaged), except an `https:` request, port 443, to a host name (no IP literal, no `localhost`) in the connect list registered for the `koda-frame:` frame that initiated it (§5.10, storage-secrets #15). Otherwise the renderer makes no network requests; the Core does                                                                           |
| Renderer proxy (storage-secrets #7)                     | Before any window opens, disable Blink DNS prefetch. A closed proxy at `127.0.0.1:9` receives requests outside the active allowlist. macOS and Windows use an in-memory PAC. Linux uses fixed rules without implicit loopback bypass and allows only exact approved HTTPS hosts on port 443. Unpackaged development also permits the development server and its HMR socket. Update the policy on registration and revocation. Main still authorizes each request against its frame. Custom protocols remain in process (R434, ADR 0044). Verify DNS, preconnect and HTTPS traffic in the isolated frame lab (§10 #15). |
| WebRTC                                                  | `webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')` on every window, so a peer connection in any frame has no UDP path; the frame bootstrap of §5.10 also removes the constructors                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Main IPC                                                | no `ipcMain.handle` channels. Renderer→main traffic is the port handshake (L01 §3.1), `koda:grant-dropped-files`, carrying only paths the preload obtained with `webUtils.getPathForFile` from `File` objects of a drop event, and `koda:window-look`, carrying a theme and a yes or no for the frame of the window that sends it (ADR 0211)                                                                                                                                                                                                                                                                           |
| Preload                                                 | exposes `platform`, `grantDroppedFiles(files)`, `requestPort`, `quit`, `onAnswerFlush`, `frameMaterial` and `setLook` on `window.koda` and forwards the Core port                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Fuses (`@electron/fuses`, applied at package time, L29) | `RunAsNode=false`, `EnableCookieEncryption=true`, `EnableNodeOptionsEnvironmentVariable=false`, `EnableNodeCliInspectArguments=false`, `EnableEmbeddedAsarIntegrityValidation=true`, `OnlyLoadAppFromAsar=true`, `LoadBrowserProcessSpecificV8Snapshot=false`, `WasmTrapHandlers=true`, `GrantFileProtocolExtraPrivileges=false`                                                                                                                                                                                                                                                                                       |

**Desktop deep links (R213).** The registered M3 routes are exactly L06 §5.18. The `session`
selector belongs to `koda://chat/<cnv>?session=<ses>`. Main and rendered content use the same
literal parser before URL normalization. Only a validated local path can change the renderer
hash. An unknown scheme owner, path segments, a duplicate query or a mismatched id prefix
cannot open a window on another origin or invoke a command. L13 will supply the knowledge route
when its document view is available. Registration follows L29 §5.1 and ADR 0022.

`RunAsNode=false` means the Electron binary cannot run Node scripts; helpers that CLIs call (for
example L05's Claude Code hook) are an HTTP endpoint on the loopback bridge or a separately built
single-file helper (L05, L29), never a Node script run by the app binary (core#24).

**Path grants.** The Core reads a user file, and writes an export, only through a grant: for a
native picker the Core mints the grants itself from the paths main returns (`os.pickFiles`,
`os.pickFolder`, `os.pickSave`; for a save path the parent directory must exist); for a drop, main
validates the paths from `koda:grant-dropped-files` (absolute, existing, regular file or
directory) and asks the Core (`paths.grant`). Every command that takes a user path takes a grant
token instead (storage-secrets #20, agents-data #20): L14 `uploads.fromPaths`; L02
`storage.export` (destination), `storage.inspectImport` (archive; it returns an `archiveId` bound to
the client for 30 min that `storage.import` and `storage.importAgents` take); L13
`knowledge.addFolder` and `knowledge.addRepo` (its local `source.path`); L10 `agents.importStage`; L12
`skills.importStage`. A grant names a file or a directory; a directory grant (from `os.pickFolder`
or a dropped folder) covers that directory and what lies under it after realpath, never a path a
symlink leads outside it. A grant is a 128-bit random token bound to the client
that asked, valid 10 min and redeemable once. Replacing or closing the desktop connection
revokes unused tokens. Picked and dropped items use the same exact file identity checks.
An invalid, expired or reused grant fails `path.grant_invalid`. A compromised
renderer cannot fabricate a disk-backed `File`, so it cannot obtain a grant for a path the user did
not pick or drop.

The preload captures only trusted drops in the isolated world. During the same gesture
`grantDroppedFiles` may claim a subset of those disk-backed files once. It returns only
tokens over a private reply port. Main accepts only the current top document, resolves the
live client from the window's port and checks it again before and after the private call.
Main refuses a dropped link, multiply linked files and relative paths. When a folder on the way is a
link, the grant is for the real name, as with the native picker (R5673). A port
replacement discards pending replies.

Main sends the Core a matching device, inode, size and modification time for each dropped path.
Use exact decimal strings for the device, inode and nanoseconds from native bigint stats.
The bounded byte count stays a number. Earlier snapshots are accepted only within numeric
precision. Compare native values again on the opened upload handle.
The Core verifies these identities at issuance and retains the original snapshot on the
single-use grant. Reject the entire batch if any path fails the machine denylist or the desktop
port closed while the Core inspected the paths. At consumption, burn the token before checking
that its canonical path still names the same type and identity, including for directory consumers.
A missing or mismatched snapshot cannot authorize a drop. Frame reads include
the attached window client, with an explicit entry flag on page navigation. Main distinguishes
the artifact and MCP app policies using the private frame kind. These fields are additive on
the private bridge. Missing client context cannot authorize a frame (R316).

**CSP** (production, sent as a response header by the `app://` handler, so `frame-ancestors` works):

```
default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline';
img-src 'self' data: blob: koda-blob: koda-img:; media-src 'self' blob: koda-blob:;
font-src 'self' data:; connect-src 'self'; frame-src koda-frame: koda-artifact:; worker-src 'self' blob:;
object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
```

Chromium enforces the HTML `<meta>` policy and the desktop header together. Both include
`koda-img:` for images, `koda-blob:` for images and media, and only the two registered
frame schemes in `frame-src`, and only `'self'` in `connect-src` (R5781). Neither permits direct HTTP or HTTPS images. Main verifies
the path, single-link file identity and content hash of each resolved blob before
streaming from the same handle. It checks ownership and file identity between chunks
and supports a single byte range. HTML and SVG are attachments of type
`application/octet-stream`.

`style-src 'unsafe-inline'` is kept because Radix and motion inject style elements; with scripts
restricted to `'self'` and no remote `img-src`/`font-src`, CSS cannot exfiltrate. Shiki uses its
JavaScript regex engine, so no `'wasm-unsafe-eval'`. The web build keeps the CSP `<meta>` in
`index.html` with `connect-src 'self'`; the Vite dev server adds the attach address of L30 §5.1 rule 2
(`ws://127.0.0.1:<port>`, default port 7317) to `connect-src` only while the dev-attach plugin is registered (L30 §5.1). The remote PWA's CSP,
including its relay origin, is L24's.

### 5.9 Custom protocols

All registered with `protocol.registerSchemesAsPrivileged` before `ready`; none has `bypassCSP`,
`corsEnabled` or `allowServiceWorkers`.

| Scheme                                          | Privileges                                           | Handler                                                                                                                                                                                                                                                                                                                               | Serves                             |
| ----------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| `app://koda/…`                                  | `standard`, `secure`, `supportFetchAPI`, `codeCache` | main reads `out/renderer`; path normalised and must stay under the root; extension → MIME allow-list; else 404                                                                                                                                                                                                                        | the UI                             |
| `koda-blob://<blb_id>[?d=<derivative>]`         | `standard`, `secure`, `stream`                       | main asks Core `blobs.resolve` (L02 §5.6); serves with `Content-Type` from the row, `X-Content-Type-Options: nosniff`, `Content-Disposition: inline`. Image blobs are served only as their `display-image` or `thumbnail` derivative (L14); `text/html` and `image/svg+xml` are served as `application/octet-stream` and never inline | uploads, artifact images, previews |
| `koda-img://proxy/<base64url(url)>[?t=<token>]` | `standard`, `secure`                                 | main asks Core `media.fetchImage`; served only if the URL matches a `media_allowlist` row (host, and the path prefix of a `default` row) or `t` is a valid `media.allowOnce` token; a redirect is followed only under the same test (§5.11)                                                                                           | remote images                      |
| `koda-frame://<frame id>/`                      | `standard`, `secure`                                 | main asks Core for the registered frame content; headers in §5.10                                                                                                                                                                                                                                                                     | MCP Apps                           |
| `koda-artifact://<token>/<entry>`               | `standard`, `secure`                                 | main asks Core `artifacts.resolveFrame` (L01 §3.6); token map, path rules and headers are L14 §5.9's                                                                                                                                                                                                                                  | HTML artifacts                     |

The page accepts the Core port only from `event.source === window` with `event.origin` equal to
the expected origin for the build: `app://koda` when packaged, the dev-server origin when unpackaged
(L01 §3.1).

### 5.10 Rendered-content exfiltration controls

- **Images**: no remote URL is ever loaded directly (CSP + egress block). Message blocks keep the
  original URL; components render an `<img>` only for `data:`, `blob:`, `koda-blob:` sources or
  allow-listed hosts through `koda-img:`; other remote images render a placeholder "Load image from
  `<host>`" with **Load once** (`media.allowOnce`) and **Always load from this host**
  (`media.addHost`). In runs marked tainted (L09), even allow-listed images from that run need a
  click. `koda-img` fetches go through the SSRF guard (§5.11). A redirect from an allow-listed URL
  is followed only when the next hop also matches `media_allowlist`; any other hop ends as the
  placeholder naming the new host (storage-secrets #8). A `media.allowOnce` token covers the
  redirects of its one URL. Tokens live in the Core's memory; the first fetch that reaches the
  network uses the token up, and for the rest of its 10 minutes the token serves that URL from the
  `cache/img` copy only (a re-render does not ask again). Main answers `koda-img` with the image
  (`nosniff`), `403` with `X-Koda-Blocked-Host: <host>` for a URL the Core will not fetch, and
  `502` for a failure. Main never fetches a remote URL itself (R129). An image element cannot
  inspect a response header. On an error the local UI can query `media.blockedRedirect` for the
  last refused redirect of that exact source URL (R209). Each attempt replaces the previous
  record, even on a cache hit. A late reply cannot restore an older record. The Core retains
  at most 128 SHA-256 digests in memory. For 30 seconds after a denial the lookup returns only
  the blocked hostname. Otherwise it returns null. This lookup never sends a network request,
  writes to disk or adds a grant. The renderer derives the original host from the source URL.
  On a redirect it displays the denied hop and asks before granting that whole host. The dialog
  explains that the site may see the connection's IP address. Both actions retry the original
  URL. A one-time token never becomes a host-wide grant.
- **Agent-rendered blocks** (core#14): blocks an agent produces with `render_block` (L08 §5.11),
  and any card or link block from a tool, resolve remote resources (link previews, `og:image`,
  favicons, images) at tool time only for hosts in `media_allowlist`; for any other host the Core
  stores the URL and the renderer shows the placeholder above (contract: `MediaItem.remote`,
  `CardItem.remoteImage`, `LinkPreview.remoteImage` = `{ url, host }`; a gallery item that is only
  a placeholder has `src = 'data:,'`; R118). A `render_block` call that carries a
  remote URL has class `network` and goes through L09's egress step; it is not inert.
- **Cards of services** (L08 §9.4): the picture of an item is loaded without a click when its host
  is in the list that Koda's own table has for that service (`pictures`, such as `.ytimg.com` for
  YouTube), also in a tainted session. The address is a field of the service's answer and not text of
  a model, and the request tells only the service's own host what it already knows. It goes through
  the SSRF guard as `image-proxy`, with the redirects of its one URL, and the bytes must be an image.
  The picture of any other host, and one that fails or is late, stays a placeholder with its host.
- **Link previews**: generated by the Core automatically only for URLs the local user typed; URLs
  written by agents or tools get a preview only on click ("Show preview") or when the host is
  allow-listed. `og:image` and favicon are fetched by the Core and stored as blobs; the preview's
  `image`/`favicon` are `koda-blob://` URLs. The `links.preview` command uses chat scope and
  fetches one page on request through the `link-preview` consumer. It grants no ongoing access.
  An image outside the allow-list remains a placeholder even when its page is requested.
  The optional message id scopes the image cache entry and identifies the session. Look up
  the message again before loading each image and before serving the result. A missing message
  or tainted session suppresses automatic images and icons, even on an allowed host. A click on
  the page authorizes the page alone. A requested preview keeps a 24-hour
  blob reference (L02 §2.3). A tool preview stays attached to its tool result. Single links and
  lists offer the action separately from the link itself. A reply applies only to the message
  and URL that requested it. The title still opens the original URL. A `remoteImage` in the
  reply follows the same click rules as a card, including inside a compact thumbnail (R211).
- **Links**: markdown rendering does not enable raw HTML. Clicking an `http(s)` link opens the system
  browser through main; `koda://` links follow the deep-link allow-list (§5.8); when the visible text
  is a URL whose host differs from the target host, the UI shows the real URL first (key
  `chat.link_mismatch`). A text without a scheme names a host too when it is one (`github.com`) or
  holds one with a path (`github.com/acme`). The endings are a closed list, so that a version, a file
  or a name of code (`v1.2`, `README.md`, `node.js`) opens at once; `www.` in front is the same host
  (R4743). When markdown displays a different host, the label opens a review
  dialog. The only outbound link appears there with the actual address and an explicit cancel
  action. Valid chat links in markdown and link cards stay in the current renderer, and invalid
  `koda:` targets have no link action. Image URL handling remains separate. Markdown outside of the
  chat (a task description, an issue, a review, a skill, a file of an agent) uses the same link with
  a shorter list: `http(s)` and `mailto:` as §5.12 allows them, and the mention of an agent.
  Everything else, a relative link and an anchor too, keeps its text and has no address, because a
  relative link resolves inside `app://koda` and would replace the app. Its images show their text.
- **MCP Apps**: rendered in `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer" allow="">`
  pointing at `koda-frame://<random 128-bit id>/`. No `allow-same-origin` (the frame origin is
  opaque), no `allow-top-navigation*`, `allow-popups`, `allow-forms`, `allow-modals`,
  `allow-downloads`. The handler sends `Content-Security-Policy: default-src 'none'; script-src
'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data:
blob:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors app://koda` and
  `Referrer-Policy: no-referrer`. The one exception to `connect-src 'none'`: an MCP App whose
  resource declares connect domains gets those of them the user allowed for that server (L15).
  The handler prepends the single frame bootstrap below. The bridge listens in the parent
  under L15 §5.13. Main blocks every frame navigation after the first load and denies
  media permissions to `koda-frame:`. Frame ids are registered by
  `frames.register` and expire 10 min after the iframe unmounts. The parent accepts `postMessage` only from that iframe's
  `contentWindow` and validates each message with the MCP Apps bridge schema (L15). The listener is active at frame commit, before paint, and is replaced or removed in the same commit as the bridge.
- The private `frames.resolve` request uses `mount` to retrieve the document. A `touch`
  revalidates the live client and its access without returning the document a second time.
  An `unmount` starts the expiry period. A lost client stops renewing, so a crashed window
  cannot retain live access indefinitely (R325). The desktop checks for detached frames
  every second, renews a live mount after five minutes and revokes all the window's
  leases on reload or process loss. A rejected mount never unmounts a different frame.
  Main serializes updates to the session proxy and still checks each request against the
  initiating frame's own domains. If the parser asks for a local artifact asset before
  the document URL is available, main waits for navigation and checks the same frame,
  parent, lease and committed URL again. An empty URL grants no access (R434).
  Failure to install the initial proxy keeps both active
  content protocols unavailable. Only an authorized server resource
  can supply connect domains. A `frames.register` request for an artifact version instead
  uses the bounded, self-contained page with the artifact policy and no bridge. A device
  cannot call either registration route. See ADR 0039.
- **One frame CSP.** The policy text above is exported once, as `frameCsp(connectDomains:
string[]): string` in `src/contracts/security/frame-csp.ts` (pure, no imports; an empty list
  yields `connect-src 'none'`, otherwise the listed `https:` origins). The `koda-frame:` handler
  sends it as the response header. Convert only absolute HTTPS origins to canonical URL origins.
  Discard credentials, wildcards, IP literals, non-root paths, query strings, fragments and control
  characters. Deduplicate the result and deny connections if nothing survives. The handler still
  checks the effective destination at request time (§5.8). The paired-device renderer (L24 §5.12, L15 §5.13, L30) puts the
  same string in the `<meta http-equiv="Content-Security-Policy">` that opens each document in a frame,
  so `frame-ancestors` (ignored in a meta element) is the only directive that differs in effect.
  HTML artifacts use L14 §5.9's policy, exported beside it as `ARTIFACT_CSP` from the same file.
  A test compares both renderers' output with these exports, so the texts cannot drift.
- **Gesture evidence (R950).** Before app scripts execute, the bootstrap posts a private random
  challenge to the parent and captures the native sender and clock. Only trusted click or keydown
  events repeat this challenge with a timestamp. Only a bridged parent listens, pins the first
  challenge per mounted opaque window, and never returns it to child code. The paired block
  carries only the already intersected connection origins (up to 64). A missing list permits
  no network connections. See L15 §5.13.
- **One frame bootstrap** (storage-secrets #7). CSP does not govern WebRTC or DNS hints, so the same
  file exports `FRAME_BOOTSTRAP`, a script that deletes `RTCPeerConnection`,
  `webkitRTCPeerConnection`, `RTCDataChannel` and `RTCSessionDescription` from the frame's global
  object before any other script runs and removes every `<link rel="dns-prefetch|preconnect|
prefetch|prerender">` element (including ones added later, through a `MutationObserver`). It is
  prepended by the `koda-frame:` handler, by the `koda-artifact:` handler to every HTML entry, and
  by the frames of both device renderers (L24 §5.12, L15 §5.13), which link to it rather than
  restate it. The session rows of §5.8 (renderer proxy, WebRTC policy) cover every frame at once on
  the desktop; the bootstrap is the only control in the device browser.
- **HTML artifacts**: rendered from `koda-artifact://` under the same sandbox rules, with L14 §5.9's
  CSP and the frame bootstrap; artifacts get no bridge.
- Other artifact types (sheet, pdf, document, slides, markdown, code, chart, image) are parsed by the
  Core into `ArtifactContent` data and rendered by React; no HTML from them reaches the DOM.

### 5.11 SSRF guard

One guard, `net.guardedFetch(consumer, url, opts)`, used by every Core fetch of a URL that did not
come from the user's own configuration (core#40). It lives in `core/provider-net/guarded/` and is
offered as its own port (`GuardedFetch`), so tools never see the provider funnel (R109). The address rules are fixed; limits are per
consumer.

| Rule          | Value (all consumers)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Schemes       | `http`, `https` only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Address check | resolve all A/AAAA records; reject if any is not global unicast per the IANA IPv4 and IPv6 special-purpose address registries — among them loopback, private (RFC 1918), link-local (169.254/16, fe80::/10), CGNAT (100.64/10), `192.0.0.0/24`, benchmarking (`198.18.0.0/15`), reserved (`240.0.0.0/4`), multicast, unspecified, broadcast, `0.0.0.0/8`, ULA (fc00::/7) — or the cloud metadata addresses; and reject any IPv6 form that embeds a rejected IPv4 address (IPv4-mapped `::ffff:0:0/96`, NAT64 `64:ff9b::/96` and `64:ff9b:1::/48`, 6to4 `2002::/16`, Teredo `2001::/32`) (storage-secrets #16) |
| Pinning       | connect to the checked IP (custom `lookup`), so DNS rebinding cannot swap it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Redirects     | each hop re-checked by the address rule; count per consumer; `image-proxy` and `block-resolve` also require each hop to match `media_allowlist` (§5.10)                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Headers       | no cookies, no auth, no referrer; `Accept`, `Accept-Language`; user agent per consumer. Two consumers send what their owner defines and nothing else: `mcp-oauth` (form bodies, a BYO client secret, the RFC 7592 registration token, L15 §5.8) and `push` (the VAPID `Authorization` header and the encrypted body, L24 §5.10) (integrations #28)                                                                                                                                                                                                                                                            |
| Proxy         | if `HTTPS_PROXY` is set, the Core resolves and checks the target first, then opens a `CONNECT` tunnel through the proxy to the checked IP literal and sends the host name as `Host` and SNI, so the address reached is the one checked; a proxy that refuses IP-literal targets makes the fetch fail `net.ssrf_blocked` (storage-secrets #16)                                                                                                                                                                                                                                                                 |

| Consumer                         | Owner         | Ports               | Redirects | Timeouts (connect / total) | Size cap                                           | User agent         | Notes                                                                                                                                                                                                                                                                                                                                                                                              |
| -------------------------------- | ------------- | ------------------- | --------- | -------------------------- | -------------------------------------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `link-preview`                   | L03           | 80, 443             | 3         | 3 s / 8 s                  | 1 MiB HTML; images as `image-proxy`                | `Koda-Preview/1`   |                                                                                                                                                                                                                                                                                                                                                                                                    |
| `image-proxy` (`koda-img`)       | L03           | 80, 443             | 3         | 3 s / 8 s                  | 10 MiB; `image/png\|jpeg\|gif\|webp\|avif`, no SVG | `Koda-Preview/1`   | cached in `cache/img` 24 h keyed by URL hash                                                                                                                                                                                                                                                                                                                                                       |
| `block-resolve` (`render_block`) | L08           | 80, 443             | 3         | 3 s / 8 s                  | as `link-preview`                                  | `Koda-Preview/1`   | allow-listed hosts only (§5.10)                                                                                                                                                                                                                                                                                                                                                                    |
| `web-fetch` (`web_fetch` tool)   | L08           | 80, 443, 8080, 8443 | 5         | 5 s / 30 s                 | `max_bytes`, ≤ 10 MiB                              | `Koda-Agent/1`     | loopback exception below                                                                                                                                                                                                                                                                                                                                                                           |
| `knowledge-link` (links, feeds)  | L13           | 80, 443             | 5         | 5 s / 30 s                 | 10 MiB; types per L13 §5                           | `Koda-Knowledge/1` | conditional requests with `etag` / `lastModified`; `304` returns no body                                                                                                                                                                                                                                                                                                                           |
| `mcp-oauth` (MCP OAuth requests) | L15           | 443, `https` only   | 0         | 5 s / 15 s                 | 256 KiB                                            | `Koda-MCP/1`       | every OAuth request to a URL taken from server or authorization-server metadata (L15 §5.8); no cookies; exemptions: a URL whose origin equals the user-configured server origin (edge5#8; that origin's own scheme, so a loopback `http` server keeps working), and an origin the user confirmed for that server (below), which is exempt from the address and port rules only, never from `https` |
| `push` (Web Push sends)          | L24           | 443, `https` only   | 0         | 5 s / 10 s                 | 4 KiB response                                     | `Koda-Push/1`      | every send to a device's registered push `endpoint` (L24 §5.10); the endpoint comes from a device, not from the user's configuration (code-remote-release #14)                                                                                                                                                                                                                                     |
| `model-download`                 | L11, L13, L14 | 443, `https` only   | 3         | 10 s / 120 s               | exact manifest length ≤ 128 MiB per file           | `Koda-Models/1`    | after consent only. Initial host `huggingface.co` or `raw.githubusercontent.com`, redirect only to these or `us.aws.cdn.hf.co`. Verify SHA-256 before use. A `range` asks for one part of a file (L14 §5.5.1)                                                                                                                                                                                      |
| `catalogue` (models.dev refresh) | L04           | 443, `https` only   | 0         | 5 s / 15 s                 | 25 MB; JSON, gzip accepted                         | `Koda-Catalogue/1` | the L04 §5.3 refresh of `https://models.dev/api.json` with `If-None-Match`; host fixed at compile time (`providers/brands.ts`); in M2 served by provider-net's HTTP funnel with these rules until `net.guardedFetch` lands (R100)                                                                                                                                                                  |

**Unsent requests (R4070)**: the connection transport marks a failure that happened before the
socket could carry the request: a blocked address, DNS, a refused connection or a failed TLS
handshake. A caller may treat only a marked failure as proof that nothing was sent. A reset has the
same error code and is not marked.

**Guarded WebSocket (R4300)**: `SocketTransport.open` serves the vendor streams that are not HTTP
(the Discord Gateway, L18 §5.14). It takes `wss:` on port 443 only and compares the host with the
caller's origin list before it resolves the name. Every answer must be global unicast, the socket
opens to the checked address (through the `CONNECT` tunnel with `HTTPS_PROXY`), and a redirect is
refused. It offers no compression, so `maxBytes` bounds what is held in memory for a message, and
it stops reading while 4 MiB or 1,000 messages wait. The handshake has 10 s. Abort closes a pending
handshake and an open socket. No error carries the address, a header or what the peer sent.

**Loopback for `web_fetch`**: a coding agent may fetch its own dev server. `web-fetch` may reach
`127.0.0.1`, `::1` or `localhost` only on a port that `Workspace.listListeningPorts` (L08) reports
as held by a process owned by the same session (its shell jobs or terminals), only on the local
execution target, and never on a port Koda itself listens on (remote server, dev attach, OAuth
redirect listeners). Every other loopback or private address stays blocked. Browser navigation
(L23) applies the address rules through its proxy listener (L23 §5.1, L09 §5.11).
With `HTTPS_PROXY` set, `net.guardedFetch` sends an `http:` hop through the proxy too (a `CONNECT`
tunnel to the checked address), never direct; the consumer's content-type list is enforced for
every 2xx response, and a `media_allowlist` path prefix matches on a segment boundary (`/u`
admits `/u/x`, never `/uploads-evil`) (adv-m3 tools #20). The match is on the **exact address and port** (adv-m3 tools #4): a listener owned by the session's
job must accept the address the socket connects to (`127.0.0.1` matches a `127.0.0.1`, `0.0.0.0`
or dual-stack `::` listener; `::1` a `::1` or `::` one; `localhost` tries `127.0.0.1`, then
`::1`), the socket connects to that literal, and no listener of any other process may accept the
same address and port (a shared port is refused). Compare nonempty sets of socket inodes,
not descriptor counts. An inherited socket counts once and any new or lost listener invalidates
the exception. An image redirected off the allow-list returns its host separately to the placeholder.
The error detail is fixed, so a remote host never supplies trusted error text. A one-time grant
also covers redirects when the first host was already listed. The exception never applies to a hop reached by
a redirect from a hop that was not itself a loopback target. Koda's own ports are the dev-attach
default (7317) and every socket the Core and main hold themselves (read from the process table,
without descendants). macOS and Windows have no such table to read, so each listener of the Core also
names its port itself, from its opening to its end (R5405). Listeners of other programs are read from `/proc` on Linux; macOS and Windows report none at
M3, so the exception fails closed there (L08 AC 26 holds on Linux only until a listener reader
exists for those platforms).

Hosts the user explicitly configured (custom provider base URL, local model server, MCP HTTP URL,
SSH hosts) are not subject to the private-address rule; they are not reachable through previews,
the image proxy or the tools above.

**Confirmed authorization-server origins** (storage-secrets #11, integrations #7; R58). The
`mcp-oauth` restriction is one the user can lift knowingly for one server. When a discovery or
endpoint URL fails the address rule (a private address), the port rule (not 443) or both, and no
other rule, the guard sends nothing to that origin and L15 §5.8 stops the flow at its issuer-confirmation step,
which shows the origin, why it was refused and the risk statement `mcp.oauth.private_issuer_risk`
in a local-desktop dialog. On confirmation the origin is stored on the server row
(`mcp_servers.oauth_allowed_origins_json`, part of its `config_hash`, L15 §2.1) and is user
configuration in the sense of the paragraph above: exempt like the server origin, for that server
only. Never offered, and never exempt: a non-`https` scheme, link-local addresses and the cloud
metadata addresses.

**Connection requests (R640).** A Core-only transport uses the same pinned hop,
proxy and decoded stream limits. It checks every DNS answer again on send. A preflight
can request private-origin approval but cannot authorize a later socket. Distinguish
the configured server origin (loopback HTTP allowed) from individually confirmed HTTPS
origins. Never infer an exemption from the submitted URL. User-configured MCP endpoints
use their exact origin, public service endpoints use HTTPS on port 443. Only explicitly
configured self-hosted integration origins may opt in to private HTTPS. No credentials
or caller-supplied routing headers go to a registry or managed runtime host. Expose
redirect metadata for manual runtime downloads only. Never follow a redirect implicitly.

| Policy      | Methods and destination                                      | Connect / total                 | Decoded response             |
| ----------- | ------------------------------------------------------------ | ------------------------------- | ---------------------------- |
| MCP         | GET, POST and DELETE at the configured origin                | 5 s / 30 min, bounded by caller | 32 MiB                       |
| Integration | REST methods at listed origins                               | 5 s / 120 s                     | 64 MiB                       |
| Registry    | GET at the MCP listing, npm metadata and PyPI JSON endpoints | 5 s / 15 s                      | 16 MiB                       |
| Runtime     | GET at listed Node and GitHub release origins                | 10 s / 120 s                    | Manifest limit up to 256 MiB |

### 5.12 Input validation and audit

- All client input is validated by L01 §5.10. Additional rules: strings default to ≤ 64 KiB unless
  the schema says otherwise; paths are absolute, NFC, no NUL, ≤ 4 096 bytes (a non-NFC path, such
  as `folders.trust { path }`, fails `rpc.invalid_input`; the Core does not normalise it, so the
  renderer normalises what a picker returns — macOS may give NFD — before sending); URLs parse with the
  WHATWG parser and are checked for scheme; IDs match their prefix regex; enums are closed.
- HostBridge messages from the Core are validated in main with the same schemas; main never
  executes a path or URL it did not validate.
- **External-URL allow-list** (integrations #6, treated as a BLOCKER). Every URL handed to the OS
  browser passes one function, `isOpenableExternalUrl(url, source)` in
  `src/contracts/security/external-url.ts` (pure, no imports), checked by the Core before it asks
  and again by main in `os.openExternal` (L01 §3.6) and in the new-window handler (§5.8), which
  refuse anything else with `net.blocked_scheme` and open nothing. The URL must parse with the
  WHATWG parser, carry no userinfo and no control characters, and:

  | `source`                                                                                  | Allowed                                                                                                |
  | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
  | `server` — a URL supplied by a server, vendor or metadata document, not typed by the user | `https:`; `http:` only when the host is a loopback literal or name (`127.0.0.0/8`, `::1`, `localhost`) |
  | `link` — a link the user clicks in rendered content or a URL the user typed (§5.8, §5.10) | the `server` set, plus `http:` to any host and `mailto:`                                               |

  `server` URLs are, among others: an OAuth `authorization_endpoint` (L15 §5.8, L16), an MCP URL
  elicitation (L15 §5.11), a device-flow `verification_uri` / `verification_uri_complete` (L16
  §3.3, §5.10), a provider or forge sign-in or console URL from an API answer (L04, L20). Their
  owners check the URL when it arrives (a refused one fails the flow with the owner's metadata
  error, or declines the elicitation) and never pass a refused URL to main. `file:`, `smb:`,
  `javascript:`, `data:`, registered protocol-handler schemes and every other scheme are refused
  for both sources.

- Audit events (`audit = 1`, retained 365 days, L02 §5.7): all events listed in §3.2, plus approvals
  answered and permission rules changed (L09), permission mode changed (L09), integration connected
  or disconnected (L16), MCP server enabled or consented (L15), device paired, revoked or failed
  auth (L24), host key accepted or changed (L24b), export, import (with its disabled-items report),
  backup restore (with its reset report), backup deleted, delete everything (with its results)
  (L02), safe mode entered (L01). `audit.list`
  serves them newest first.

### 5.13 Folder trust

- A folder must be trusted before it becomes an active project (L20), an agent `outputDir` or
  `extraDirs` entry outside the workspace folder (L10), or a working directory for a session.
  `trusted_folders` is the source of truth; L20's `repos.trust` is a cached copy written in the same
  transaction by `code.trustProject`. Registration can create a passive
  repository record before review. It confers no permission to execute
  project code or open the directory for an agent session.
- For a reviewed repository, the MAC-covered `config_hash` contains
  `project:v1:<project digest>:<config digest or ->` (R2356).
  The project digest covers the repository id and path, Git review and
  independently approved setup and archive scripts. A folder-only grant
  keeps the existing nullable digest. Only an exact verified project row
  can attest to these approvals. Resolve the reviewed root again, compare
  the configuration snapshot and check previous authority when signing.
  Register the covered ticket with the transaction before checking the
  decision again. Rejection releases the writer on rollback immediately.
  A failed owner write rolls back the grant or revocation and both feeds.
  Removing a project addresses its recorded path even if a link now
  points to a different trusted root.
- Trust is granted from a dialog that shows the realpath and the project config files found:
  `AGENTS.md`, `CLAUDE.md`, `.mcp.json`, `.agents/skills/`, `.claude/skills/`, `.koda/` scripts.
  The refusal itself names both (`folder.untrusted`, params `path` and `files`), because no query
  reads a folder that nobody trusts yet (R5557).
  Trusting lets tools work there (within L09 scope) and lets `AGENTS.md`/`CLAUDE.md` enter context
  (L07). MCP servers and skills found there are imported **disabled** and need their own review
  (L15, L12); setup scripts need a separate approval (L20). `config_hash` records what was shown; a
  changed hash re-prompts for the changed items only. The files are read without following links
  (a link is listed and its target text hashed, never read) and within limits (1 MiB per file,
  16 MiB and 2 000 files in all); past a limit the hash is made unique to that trust, so it reads
  as changed at the next check. The inventory checks every component
  for links, including directory entries, and hashes each file with typed
  boundaries. When content exceeds the limits, the bounded inventory
  fingerprint can still match the review shown to the user. The signed
  record uses a fresh nonce in this case. It cannot establish that
  uninspected data is unchanged or approve execution of that content.
  Project removal matches the expected project digest before revocation,
  preserving a later folder or project grant (R2357).
- Cannot be trusted (`folder.forbidden`): filesystem root, the home directory itself, any path in
  L09's denylist, the Koda data dir, `/etc`, `/usr`, `/System`, `/Library`, `C:\Windows`,
  `C:\Program Files*`. Trusting a folder covers its descendants.
- A path is tested against the trusted folders as it resolves on disk, never lexically: walked one
  segment at a time, each existing prefix realpath'd before the next `..` applies, missing
  segments appended as written; a relative path is never trusted. So `<trusted>/../x` and a link
  inside a trusted folder that points outside it are not trusted.
- An import clears every trust (L02 §5.10).

### 5.14 Row MAC for guardrail-critical rows

Output watchers wait for the existing verification pass at unlock (R468). They discard
superseded or closed sessions and read the effective directory again at use. A stored
directory alone cannot grant file access.

Where no sandbox confines a process Koda started (Windows with `allowUnsandboxed`, CLI runtimes whose
shell is unmediated, `full-access`), that process can open `koda.db` and widen its own permissions
(core#28). Rows whose only purpose is to widen access therefore carry a MAC. This is **tamper
evidence**, not a boundary (core3#7): it is meaningful on macOS, where the Keychain ACL keeps the
wrapped key and the anchor below from other processes of the user. Off macOS the anchor is stored
in `koda.db` with the rows, so it detects nothing that a writer of the database does, whatever the
wrap method: with DPAPI or a secret service any process of the same user, including an approved
unsandboxed command, can unwrap the vault key, compute valid MACs and rewrite the anchor; with a
passphrase vault such a process cannot sign, but it can still write back an older anchor value
together with the older rows, or a clear anchor with a `reset` marker, and both verify
(storage-secrets #12). The `guardrails.unsandboxed.ack` text (L09 §5.10) states this residual.

**Covered-row registry (core4#3).** `core/secrets/covered-rows.ts` exports `COVERED_ROWS`, the single
list of covered tables. Each owner registers its entry from its own module (wired in
`core/api/compose.ts`): `{ table, owner, key, columns (canonical order), kind, defaults, narrower,
sanitize }`. `kind = 'default'` rows have a compiled-in default for every covered column (a table
may hold the default as a seeded row or by the row's absence); `kind = 'grant'` rows grant something
by existing. `narrower(column, a, b)` returns the value that allows less (owner-defined order: mode
`plan` < `ask` < `auto-edit` < `full-access`, a flag 0 before 1, `ask_first` 1 before 0,
`reply_in_place` 0 before 1, a lower budget limit, kill switch engaged, `allow_unsandboxed` 0, an
`ack_at` of NULL, a longer denylist, a tool disabled, more effective tool classes). Lists are
compared as **sets**, never by length (adv-m3 tools #1): the narrower of two deny lists
(`guardrails.denylistExtra`) and of two tool-class overrides is their union, the narrower of two
allow lists (`guardrails.sandboxReadExtra`, `external_runtime_acks`) their intersection. Every value
is first parsed with its column's schema (a `guardrails.*` value with the setting's own Zod schema,
a flag as 0 or 1, a limit as a finite number, a class list against the catalogue); a value that
does not parse never wins, and a union the schema refuses (too many entries) keeps the stored side.
So an overlay row, a found row or a default can only narrow, whoever wrote it.

| Table / rows                                       | Owner              | Kind      | Reset action (sealing step of seed, import, foreign restore and vault reset; a row found unsigned or failing, item 2)                                                                                                                                                                                                                                                                                                                                 |
| -------------------------------------------------- | ------------------ | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `trusted_folders`                                  | §5.13              | `grant`   | deleted                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `guardrail_rules`                                  | L09 §2.1           | `grant`   | `allow` rows deleted; `ask` rows kept (an `ask` rule can only narrow) and signed                                                                                                                                                                                                                                                                                                                                                                      |
| `egress_hosts`                                     | L09 §2.4           | `grant`   | user rows deleted; `default` rows reset to the compiled list                                                                                                                                                                                                                                                                                                                                                                                          |
| `integration_postgres`                             | L16 §2.2           | `grant`   | deleted                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `chat_mode_grants`                                 | L09 §5.1           | `grant`   | deleted                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `runtime_authorizations`                           | L05 §2.4           | `grant`   | deleted                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `runtime_full_access_acks`                         | L05 §2.5           | `grant`   | deleted                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `unsandboxed_targets`                              | L09 §2.4           | `default` | per-target compiled default (`local` on `win32`: `allow_unsandboxed = 1`; every other target 0; `ack_at`, `ack_source` NULL), no seeded row (absent = default); narrower of found and default with `ack_at`/`ack_source` cleared; a row equal to its default is deleted                                                                                                                                                                               |
| `budgets`                                          | L09 §2.3           | `default` | seeded rows set to the narrower of found and seeded; per-agent rows set to the narrower of found and the seeded row of their scope, so a lower per-agent limit is kept (core5#11)                                                                                                                                                                                                                                                                     |
| `guardrail_state`                                  | L09 §2.4           | `default` | kill switch engaged if found engaged; `review_pending` as below; `epoch` and `row_versions` are never taken from a found row: they are written by the sealing step or by the reset that follows a full failure (below)                                                                                                                                                                                                                                |
| `agents` covered columns (`perm_mac`)              | L10 §2             | `default` | narrower of found and default per column (L10 "Covered columns and their defaults"; `external_runtime_acks` → `[]`; `restrict_to_output_dir` → 1; the derived `extra_dirs` — the agent's `agent_extra_dirs` rows — → `[]`, adv-m3 tools #13)                                                                                                                                                                                                          |
| `integration_grants`                               | L16 §2.2           | `default` | narrower of found and `access = 'off'`, `ask_first = 1`, `reply_in_place = 0`                                                                                                                                                                                                                                                                                                                                                                         |
| `settings` rows `guardrails.*`                     | L26 §2.1, L09 §2.5 | `default` | narrower of found and the registry default                                                                                                                                                                                                                                                                                                                                                                                                            |
| `tool_definitions` (`classes_override`, `enabled`) | L08 §2.1           | `default` | default `classes_override = NULL`, `enabled = 1`; `classes_override` set to NULL unless the found override only adds classes to the effective set (L08 §5.3 step 3); for a native tool every valid override only adds (its effective classes are the code-declared ones plus the override), so it is kept whatever the uncovered `classes` cache says, adv-m3 tools #23; `enabled` narrower of found and 1 (a disabled tool stays disabled) (core5#2) |

Reset by the same sanitize step but not MAC-covered, because each only gates a widening the user
re-consents to elsewhere: `runtime_disclosures` (L05 §2.4, deleted) and the user rows of
`media_allowlist` (§2, emptied). L02 §5.10's `import.sanitize` and L02 §5.8's foreign restore iterate
this registry and add only their own non-guardrail steps (MCP, skills, automations, hosts). A static
test fails when a table with a `mac` (or `perm_mac`) column is not registered, or a registered entry
lacks `defaults` (for `default`) or a sanitize action.

**MAC.** `mac = <vk_id>:<ver>:base64(HMAC-SHA256(rowMacKey, table ‖ 0x00 ‖ key bytes ‖ 0x00 ‖ ver ‖
0x00 ‖ canonical row bytes))`, where the canonical bytes are the owner's columns in the registered
order and `ver` is the guardrail epoch of the write (below). Computed in the same transaction as the
write, through `vault.rowMac`. The literal `unsigned` marks a row Koda wrote while it could not
sign: a `default` row inserted at its defaults while locked (item 1), or a row written by a sealing
step (lifecycle).

**Freshness (R74, core4#2).** A valid MAC alone does not stop a process from writing back rows it
copied while they were wider (an acknowledgement before its revocation, an allow rule since deleted,
an agent row before its mode was lowered). So:

- There is one monotonic **guardrail epoch**. Every covered insert, update and delete increments it
  in its transaction; a written row's `ver` is the new epoch.
- `guardrail_state` (L09 §2.4) holds, under its own MAC, `epoch` and `row_versions` = for each
  covered table `{ key: ver }` of every live signed row (this replaces the earlier signed row
  counts). `row_versions` is written only by a signed write, by a reset that re-signs rows (item 2)
  and by a sealing step; it is **never rebuilt from the rows as found** (core5#1).
- The vault keeps the **anchor** `{ epoch, stateHash, pending?, reset? }` outside `koda.db`, where
  `stateHash` = SHA-256 of `guardrail_state`'s canonical bytes. It is the highest version seen for
  every table and the exact set of live versions. macOS: a Keychain generic-password item
  `dev.koda.guardrail-anchor.<instance.id>`, created and written only by main through the bridge
  calls `vault.anchorRead` / `vault.anchorWrite` (L01 §3.6; they need no vault key), so its ACL
  admits only Koda. Windows, Linux and a headless Core: the `kernel_meta` value `guardrail.anchor`,
  AES-256-GCM under the data key with AAD `koda-anchor-v1|<instance.id>` (a sealing step that runs
  while the vault is locked writes it in clear, and the next write re-seals it; a re-key re-seals it
  under the new key in its first transaction, §5.2); being stored with the rows, it detects nothing
  a writer of the database does (stated residual above and in T15).
- **Write protocol** (crash-safe): (1) anchor ← `{ epoch: E, stateHash: H, pending: { epoch: E+1,
stateHash: H′ } }`; (2) commit the transaction; (3) anchor ← `{ epoch: E+1, stateHash: H′ }`.
  Because `db.write(fn)` runs `fn` synchronously and may not await (L02 §5.3), the port is split
  (storage-secrets #3): the owner first awaits `vault.prepareCovered(changes)` (§3.1), which takes
  the in-process covered-write mutex, reads the current epoch `E` and `row_versions`, computes the
  next `guardrail_state` bytes and `H′` from the changed keys and ops alone (the hash covers
  `epoch`, `row_versions` and `guardrail_state`'s own covered values, not the other rows' content)
  and performs step 1; it then runs its `db.write`, in which `vault.rowMac(…, tx, ticket)` signs
  each row with version `E+1` synchronously and fails `db.conflict` (the command retries) if the
  stored epoch is no longer `E`. Step 3 runs after the commit and is not awaited by the command;
  on macOS it first makes that commit durable (`db.writeDurable`), because a power loss can take the
  last commits of the database but never what the Keychain was told (R5840);
  the mutex is released after step 3, or 5 s after an unused ticket was issued. A ticket that is
  never committed is harmless: the load accepts `stateHash` as well as `pending.stateHash`. On
  macOS steps 1 and 3 are bridge calls of ≤ 5 ms; on other platforms the anchor row is written in
  the same transaction as the rows and `prepareCovered` returns at once (it still takes the mutex
  and computes the ticket). This awaited pre-step is the one sanctioned exception to "a write does
  not await" (L02 §5.3); no other work runs inside the covered transaction. If main does not answer
  step 1 within 2 s, a narrowing or a revocation takes the overlay path of item 1 and any other
  covered write fails `vault.locked` with `params.reason = 'anchor_unavailable'`; nothing is
  committed to a covered row.
- **Sealing step** (seed, import, foreign restore, vault reset; core5#1). These are the only paths
  that write covered rows without signing them. Each applies the registry reset actions, marks every
  covered row `unsigned`, writes `guardrail_state` `unsigned` with `epoch = 0` and `row_versions =
{}`, empties `guardrail_narrowings`, and writes the anchor itself (macOS through
  `vault.anchorWrite`): the sealed state `{ epoch: 0, reset: <data.epoch>, stateHash: <SHA-256 of
that guardrail_state> }` goes in as `pending` of the current anchor (write-protocol step 1), and
  the first load that finds that state finishes step 3, so a crash before the swap still boots the
  old database against the old `stateHash`. On macOS the item written is the one named by the
  `instance.id` the replaced database will carry (L02 §4.4 step 8). For import and restore this is
  L02 §4.4's `sealing` state, and a failed anchor write aborts the replacement (the old `koda.db`
  stays); for the seed it is the creation of the fresh database (L02 §2.2, no previous anchor) and
  for a vault reset the reset itself (§5.2); at the seed and at a vault reset a failed anchor write
  leaves the "Anchor unreadable" row of the lifecycle (storage-secrets #12). The one-time seal of an
  older database goes on when the anchor it finds is its own: a start that ended between its two
  writes is not tampering (R5840).
- **Verification at load** (cache build and `vault.unlocked`). Exactly two outcomes exist for
  `guardrail_state`:
  - **Verified**: its MAC verifies and its hash equals the anchor's `stateHash` (or
    `pending.stateHash`, which finishes step 3); or it is `unsigned` **and** the anchor (or its
    `pending`) carries `reset` equal to the current `data.epoch` **and** its hash equals that
    `stateHash` (the **reset case**: `row_versions` is the sealed `{}`; the unlock that signs the
    rows writes a normal anchor, which consumes the marker).
  - **Full failure**: anything else — `unsigned` without that marker and hash, a bad MAC, a hash
    that differs from the anchor (an older copy, a replay). Every covered table fails at once:
    every `grant` row is reset (deleted, or kept for an `ask` rule), every `default` row takes the
    narrower of found and default, `review_pending = 1` (modes capped at `ask`), and each row emits
    `row_mac.invalid` (`guardrail_state` with its own cause). The reset rows are signed and
    `guardrail_state` is rewritten with their versions through the write protocol.

  **An anchor that comes late (R5840).** When main does not answer the read at the unlock (a question
  of the Keychain is open), the load runs again after 30 s, three times at most. The load that cannot
  read the anchor keeps the state hash it found. A later load that reads an anchor which names that
  same state clears `anchor_unconfirmed` without asking. The first anchor that Koda writes meanwhile
  rests on the unproved state, so it removes that hash, and then only "Confirm these permissions"
  clears it.

  **Verification at each read (adv-m3 tools #2).** The load is not the only check: the process
  keeps, in memory, the `row_versions`, epoch, state hash and covered values of the
  `guardrail_state` it verified at load and of every covered write it has committed since. Every
  decision that reads a covered row verifies it at that read — its MAC **and** its `(key, ver)`
  against that in-memory record, never against `guardrail_state` as now stored — through one
  reader (`CoveredReader.effective`, `vault.effectiveCovered`, `vault.verifyRowMac`). A row that
  fails reads as its reset (a grant: absent, an `ask` rule kept; a `default` row: the narrower of
  found, default and the last verified value, so a disabled tool stays disabled and a lowered
  budget stays lowered), every mode is capped at `ask` at once, and the load runs again (at most
  once a second) to reset, report and re-sign it. A covered write whose `prepareCovered` finds
  `guardrail_state` different from the in-memory record fails `db.conflict` and runs the load
  instead of signing on top of it. Consumers: G's rules and egress hosts (a `source = 'default'`
  egress row too: while locked only the compiled list applies), L10 agent rows (an agent row that
  does not verify grants no permission flag), A's budgets and limit settings, every
  `guardrails.*` read through the kernel's settings (`coverReads`), T's tool definitions, P's
  unsandboxed targets, L03's trusted folders and the R102 consents (`model_defaults`,
  `provider_credentials`, `agents.fallback_allow_crossing`). With the anchor unreadable the
  in-memory record holds no versions and rows verify by MAC only (every mode is capped then).
  Before the first load with a vault, nothing verifies: every `default` row reads as the narrower
  of stored and default and no grant applies (as while locked). With no vault at all
  (`uninitialized`, `unavailable`), the `guardrails.*` settings and the R102 consents are read as
  stored, as before M3 (nothing can be signed or verified; the first load treats them).

  Reuse prepared statements per connection (R1980) and a prepared MAC key only for its
  data key buffer (R2260). Each lookup reads the current overlay in insertion order and
  the stored MAC again. Resolve the current key and recompute each HMAC even for repeated
  rows. Neither the query results nor a successful decision can authorize a later read.

  One synchronous tool inventory may use a single SQLite read transaction (R1981). A query
  for multiple signatures must preserve positions, duplicates and absent names (R2263).
  Apply individual checks and fallback at every position. Revocation returns `null`. A bad
  signature signals the usual integrity failure even if the other rows verify. A query failure
  aborts the whole read. The caller still checks missing keys separately and must start a fresh
  read for the next inventory or dispatch. Run availability callbacks outside this transaction.
  A cardinality mismatch withholds the full dynamic batch because positions are ambiguous (R788).

  For default rows without a scope function, the deletion check may select just the registered
  keys with the entry's filter (R2060). Apply outstanding revocations and restore known
  restrictions for unexpected gaps. An existing key still needs its own signature and
  generation check on use. Scoped rows and grants keep the complete projection. The MAC
  prefix can be encoded in one UTF-8 write, preserving every zero separator, the decimal
  version and the canonical body bytes. Existing MACs remain valid.

  With `guardrail_state` verified, every covered row's MAC verifies and its `(key, ver)` equals the
  entry in `row_versions`. A key in `row_versions` with no row is a **deleted** row, unless a
  revocation overlay row (item 1) names it, which makes it an expected delete that the merge
  records; a row whose key
  is absent is an **inserted** row (in the reset case, every row); a row whose `ver` is lower than
  recorded is a **replayed** row.

**Unlock never signs a row as found (R74, core4#1, core5#1).** No path signs a value wider than its
compiled default unless a person chose it through the owner's local-desktop command:

1. **Writes while not `unlocked`.** A command that would write a covered row while the vault is not
   `unlocked` fails `vault.locked` (`vault.unavailable` while the vault is `uninitialized` or
   `unavailable`, §4.1), with three exceptions; no other path writes a covered row while locked,
   and a `grant` row is never written while locked (L05 `acknowledgeFullAccess`, L09 rules, L03
   trust, L20 `code.trustProject` all fail `vault.locked` / `vault.unavailable`).
   - **Narrowings never touch a covered row.** A change for which the owner's `narrower` gives the
     new value for every changed column of an existing `default` row (engaging the kill switch,
     lowering a mode or a budget limit, turning a flag, a grant or `allowUnsandboxed` off, raising
     `ask_first`, lengthening `denylistExtra`, disabling a tool) is written in the command's
     transaction to the uncovered overlay table `guardrail_narrowings` (§2), never to the covered
     row. The decision cache reads every covered value as `narrower(column, stored, overlay)`, so an
     overlay row can only narrow, whoever wrote it. At the first cache build while `unlocked` with
     the anchor reachable, each overlay row is merged into its covered row as a normal signed write
     (the narrower of stored and overlay) and deleted in the same transaction. Overlay rows survive
     restarts; one whose covered row no longer exists is deleted at the merge. The same path is taken
     when main does not answer the anchor call. `guardrails.engageKillSwitch` therefore never fails
     (L09 §3.2).
   - **A `default` row inserted at its defaults** (creating an agent, a tool row from an MCP or
     integration sync) is written with `mac = 'unsigned'`; at unlock item 2 signs it at its
     defaults with a `debug` report only. Every new agent (created, duplicated, starter, imported)
     is inserted at those defaults, and its signed write sets what was chosen for it, so a Core that
     ends in between leaves a strict agent and nothing to report (R5840).
   - **Revocations and system deletes** (storage-secrets #13). Whenever a signed delete is not
     possible (vault not `unlocked`, or main does not answer the anchor call), a delete of a covered
     row is written as an overlay row with `col = '*'` and `value = "revoked"`, allowed for any
     covered table: deleting an allow rule, `folders.untrust`, revoking an acknowledgement or an
     egress host, and the system deletes of `default` rows (an MCP or integration sync that drops a
     tool, deleting an agent, L08, L10). The decision cache treats a row with a `revoked` overlay as
     absent at once, whether the row is still present or not. A `grant` row stays in place until
     the merge, hidden from listings. A `default` row stays in place too, hidden from listings, and
     decisions keep the narrower of its stored value and its default until the merge (a disabled
     tool stays disabled), unless the owner deletes the owning entity in the same transaction (an
     agent, a dropped tool row): then the key in `row_versions` with no row is an expected delete.
     At the merge the Core performs the signed delete (or, for an entity already gone, removes the
     key from `row_versions` in a signed write) and deletes the overlay row. No path widens through
     it: the overlay only removes a grant or keeps a narrower value, and a foreign process that
     deletes the overlay row before the merge restores a row that was signed when it was granted
     (T15 residual). `folders.untrust`, revoking a grant and system deletes therefore never fail on
     vault state.
2. **Unsigned or failing rows.** At unlock, and whenever verification fails later, each `unsigned`
   row and each row that fails (bad MAC, replayed, inserted) is **reset** with its registry action:
   `default` rows take the narrowest of the found, compiled and last verified values per column.
   The same restriction applies on the first read and when the reset is signed. The Core resolves
   deletions and resets before applying pending narrowings. The signed result becomes the new
   reference immediately. A changed or deleted `ask` rule keeps its verified
   scope and matcher. Other failing grants are removed. While the reference is available, a missing
   budget, covered setting or restrictive target is restored with any pending narrowing in one
   signed insert. A missing target loses its acknowledgement and cannot turn unsandboxed execution
   on. Without an in-process reference a deleted seeded row is restored at its default. Other
   deleted rows remain absent. The reset records the resulting live versions in `row_versions`.
   Integrity checks compare the signed key sets of every registered table with its live rows.
   An unexpected absence immediately starts review even when the missing row granted access
   and cannot be restored. Repeated failures schedule another load after the one-second limit.
   Loss of `guardrail_state` itself is a full failure. Rebuild it after the latest anchored epoch,
   keeping verified restrictions, reporting missing keys, and starting with the kill switch engaged
   if the previous switch state is unknown.
3. **Report.** Every reset writes `row_mac.invalid { table, id, cause, action, found }` (audit,
   inbox; L09's tables also `guardrails.integrity_failed`). `found` keeps the covered values as they
   were found, so the user can see them. A reset of an **inserted** row (its key absent from a
   verified `row_versions`: a row inserted at its defaults while locked, or every row of the reset
   case) whose found values are equal to or narrower than the default (a kept `ask` rule counts as
   narrower) is reported at `debug` only and caps nothing. Every other reset — any row that had a
   signed version (bad MAC, replayed, or `unsigned` where a signed version is recorded), any row
   with wider found values, every deleted row, and the full failure — caps every effective mode at
   `ask` until the user reviews it (L09 §5.19), because the lost signed value may have been
   narrower than the default (a longer denylist, a lower mode, an `ask` rule). Because the reset
   case requires the anchor's marker, a database edited into the import shape without it is a full
   failure, never a silent return to defaults.
4. **Review never re-signs found values.** `guardrails.reviewIntegrity` (L09 §3.2) shows each reset
   row with its `found` values and offers "Set again", which opens the owner's normal editor
   prefilled; saving is a normal local-desktop write, signed as such. There is no "accept".

While the vault is not `unlocked` the decision cache reads every `default` row as the narrower of
its stored value, its default and its overlay rows, applies no `allow` rule and no other grant row
— `ask` rules apply, verified or not, since an `ask` rule can only narrow (guardrails #14) — and
caps every effective mode at `ask` (L09 §5.19). Within one process the cache never lowers a narrowing it has applied (an
overlay row deleted by another process keeps its effect until the next restart).

**Lifecycle.**

| Event                                                                                                                                                                                                                                                                      | Covered rows                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Signed when                                                                                                                                                                                                                  |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Seed (creation of a fresh database, L02 §2.2)                                                                                                                                                                                                                              | seeded rows written with their defaults; sealing step (anchor with the `reset` marker)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | at the first unlock (reset case; nothing reported)                                                                                                                                                                           |
| Normal write (an owner's command)                                                                                                                                                                                                                                          | written and signed in the same transaction; epoch, `row_versions` and anchor per the write protocol                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | at once                                                                                                                                                                                                                      |
| Narrowing while not `unlocked`, or while main does not answer the anchor call                                                                                                                                                                                              | an overlay row in `guardrail_narrowings`; the covered row is untouched (item 1)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | merged and signed at the first cache build while unlocked; survives restarts                                                                                                                                                 |
| `default` row inserted at its defaults while locked                                                                                                                                                                                                                        | `unsigned`, key absent from `row_versions` (item 1)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | at unlock, `debug` report only                                                                                                                                                                                               |
| Import (`import.sanitize`, L02 §5.10)                                                                                                                                                                                                                                      | registry reset actions applied to the archive's rows, then the sealing step; `runtime_disclosures` deleted, `media_allowlist` user rows removed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | at the first unlock after the import (reset case, no cap: every value is at or below its default, and the archive's narrower values — lower budgets, `ask` rules, lower modes, a longer denylist, disabled tools — are kept) |
| Revocation or system delete while a signed delete is not possible                                                                                                                                                                                                          | an overlay row `col = '*'`, `value = "revoked"`; the row is treated as absent at once (item 1)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | the signed delete at the merge (first cache build while unlocked with the anchor reachable)                                                                                                                                  |
| Restore, foreign branch: the backup's `vault_keys` cannot be unwrapped here, **or** the vault is not `unlocked` when the restore is chosen, **or** the current database cannot be read or is newer than the binary, **or** a backup row fails its MAC (storage-secrets #4) | same as import: registry reset actions, then the sealing step with the `reset` marker. The native confirm of the restore says "Permissions you granted (trusted folders, Always-allow rules, acknowledgements) will have to be granted again" (key `storage.confirm.restore.detail`); the rows reset are listed in `storage.lastImportReport` (`source = 'restore'`, L02 §3). Narrower values are kept and nothing is reported as tampering                                                                                                                                                                                                                                                                                                                                                                               | at the first unlock after the restore (reset case, no cap)                                                                                                                                                                   |
| Restore, same-machine branch: the vault is `unlocked`, the current covered rows are readable and verified, and every backup row verifies under the current key — one test made before the swap                                                                             | before the swap L02 §5.8 lists the covered rows of the backup that allow more than the current ones (rules, acknowledgements, trusted folders, unsandboxed targets, modes, flags and grants above the current values) in the native confirm; on Yes **every** covered row of the backup, not only the wider ones, is re-versioned (new epoch) and re-signed in the sealing step as a local-desktop write and the anchor advances                                                                                                                                                                                                                                                                                                                                                                                          | at the restore                                                                                                                                                                                                               |
| Vault reset (§5.2)                                                                                                                                                                                                                                                         | registry reset actions, then the sealing step; never re-signed as found                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | at the reset's unlock (reset case)                                                                                                                                                                                           |
| Re-key (§5.2)                                                                                                                                                                                                                                                              | re-signed in the re-key batches with the same `ver` after verifying under the old key; a row that fails follows item 2; off macOS the sealed anchor is re-sealed under the new key in the first batch (storage-secrets #12)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | in the batch; a retired key id is accepted until done                                                                                                                                                                        |
| Anchor unreadable, on any platform: missing, undecryptable, denied (macOS Keychain, e.g. after a signature change, R31) or, at the seed or a vault reset, not writable (storage-secrets #12)                                                                               | rows are verified by MAC only (an `unsigned` `guardrail_state` waits for the confirmation); every effective mode is capped at `ask` and `guardrails.anchor_unconfirmed` lists the covered rows that allow more than their defaults; "Confirm these permissions" (local-desktop, native confirm) writes a new anchor at the current epoch (after processing an `unsigned` state as the reset case, and a state whose MAC does not verify as a full failure — never re-signed as found, adv-m3 tools #12), the user having seen the list and the text (key `guardrails.anchor_unconfirmed.stricter_removed`) "Settings that were stricter than the defaults (an engaged kill switch, ask rules, lower modes and budgets, extra denied paths) may have been removed; check them", which is shown even when the list is empty | at the confirmation (the anchor; rows keep their MACs)                                                                                                                                                                       |

**Legacy sealing at M3 (R104).** Migrations are SQL-only (L02 §5.4), so a database created before
`20261221000500_row_mac` is sealed by a boot step (`core/secrets/row-mac/seal-legacy.ts`): once,
while `kernel_meta` `guardrail.legacySealDone` is absent, it applies the registry reset actions,
marks covered rows `unsigned`, writes the anchor as in the sealing step above and sets the marker
in the same transaction. No release precedes M11, so only development databases take this path.

**M3 implementation notes (package M).** Where the M3 code differs from or narrows the text
above:

- _Registration._ `core/api/compose/row-mac.ts` registers the M3 entries of every owner
  (`guardrail_state`, `guardrail_rules`, `egress_hosts`, `budgets`, `unsandboxed_targets`,
  `tool_definitions`, `agents`, the `guardrails.*` rows of `settings`, and the R102 consents
  `model_defaults` and `provider_credentials`) at step 2; `trusted_folders` is registered by
  `createSecrets`. Every owner signs through one compose adapter (`compose/covered.ts`) that takes
  the canonical bytes from the registered entry, so no owner keeps a second column list (M3
  integration, R120). `agents` sign in the write that changes a covered column (update) or right
  after the insert (create, duplicate, onboarding). Until then the unsigned row is capped.
  Signing verifies the original insert snapshot or the previous signature under the write lock.
  This covers the output folder, the extra-folder list, its restriction and fallback destination
  as well as the permission flags (L10 §2).
  `settings.set` signs workspace `guardrails.*` rows; the two consents are signed right after
  their write. With a vault that is locked, a narrowing goes to the overlay and a widening fails
  `vault.locked`; with no vault at all (`uninitialized`, `unavailable`, `unreadable`) rows are
  never trusted from disk. A narrowing can only restrict the compiled default. Before setup a
  local selection of a fallback can hold consent in memory for that exact model until restart
  or vault activation. A consent writer signs only when the values in the transaction still
  match the authorized change. The first load handles unsigned rows as a reset.
- _Report causes._ `row_mac.invalid.cause` names the case: a row with no recorded version is
  `inserted`, a key of `row_versions` with no row is `deleted`, a lower or unknown version is
  `replayed`, a recorded row whose MAC is `unsigned` or does not verify is `unsigned` /
  `mac_mismatch`, and a full failure of `guardrail_state` is `unsigned` or `anchor` (R119; the
  older `missing_row` and `version_rollback` stay in the enum, unused). Rows inserted at or below their default are recorded at `debug` and cap nothing.
- _Absent default rows._ A narrowing of a key that has no row in a table whose absent row is the
  default (`unsandboxed_targets`) is merged as a new signed row holding the narrowed default.
- _Events and topics._ `guardrails.anchor_unconfirmed` is emitted once per change of the listed
  rows, not at every load. The load publishes the `guardrails` topic only when a decision can
  change (a reset that changes a value or caps, an overlay merge, an insert or delete, the kill
  switch or the review flag), not for the re-signing of the reset case.
- _Native tool classes._ An empty native class override resets to `NULL` when sealing. Native
  tools always include their code-declared classes. Nonempty valid additions and disabled
  tools survive the reset (L02 AC 33).
- _Same-machine restore_ (`row-mac/same-machine.ts`, R5528). The test before the confirm and the
  sealing transaction ask the same question: the state and every covered row of both databases
  verify under the key that signs now, and that key is the active one of the backup. A row that is
  unsigned and at or below its default passes, because the next load would only sign it. The check
  of the staged copy runs before any other sealing step and the signatures are written after the
  last one. When the backup allows something that the confirm did not show, the restore ends with
  `db.conflict` and the person can ask again. The new epoch is one above the higher of the two. The
  confirm also names what narrows now and is missing in the backup, such as an `ask` rule or a kill
  switch that is engaged.
- _Tests of the Keychain at a restore._ The import and
  foreign restore paths exercise the Keychain bridge with a fake host. Their pending reset
  survives step 1 of the first signature after a verified reset (ADR 0014).
- _The Keychain addon_ (`helpers/keychain/main.c`, `src/main/bridge/keychain.ts`, R5627). Main loads
  `koda-keychain` from the package on macOS only. It knows items with the name
  `dev.koda.guardrail-anchor.<instance>` and nothing else. macOS lets one program read an item, the one
  that made it, but any program can delete the item and make another. So the addon looks at the list of
  programs first. An item that more than one program may read is never read. A write replaces it, and
  also one that macOS keeps from Koda, as after an update with another signature. macOS lets a program
  change a value that it may not read, so a write tries to read first. In a closed Keychain the item
  stays. The addon switches the questions of macOS off while it works, so a refusal comes at
  once and the Core has 2 s to spare. A build of a developer and a smoke run have no Keychain.
  The CI job `helpers-macos` runs it against a real Keychain, and a signed app on a Mac is still to be
  tried (`m3-verify` 10, checklist M1).
- _The anchor at a vault reset_ (`row-mac/vault-reset.ts`, R5627). With a Keychain the pending slot is
  written before the transaction, beside the slot that the rows still have. A Core that ends in between
  starts with the old rows, and they verify. A stricter value that comes while main writes ends the
  reset with `db.conflict`. A Keychain that refuses does not stop a reset: the first load then waits for
  the confirmation, with every mode at `ask`.

### 5.15 M1 implementation choices

Where the sections above leave a choice open for M1, `core/secrets` does the narrowest thing:

- **Reset without a passphrase.** `vault.reset` carries only `{ confirm: 'RESET' }`, so the new key
  is wrapped by `safeStorage`. Where no secure OS key store exists (headless, `basic_text`), reset
  fails `vault.unavailable` and changes nothing; the user re-runs `koda-core vault init` on a fresh
  data directory instead. An optional `passphrase` on `vault.reset` is an open contract addition
  (§11).
- **Native confirm declined.** `secrets.reveal`, `secrets.copy` and `vault.reset` fail
  `rpc.cancelled` when the native confirm answers No; nothing is returned, written or audited.
- **Unreadable reads.** A read of a row that is not `ok`, or whose AEAD fails under its key, fails
  `vault.unreadable` with `params.status`; an AEAD failure also marks the row `unreadable`
  (`secret.updated`, `vault` topic). A row whose key this process does not hold fails
  `vault.unreadable` and is **not** marked: that is a re-key not finished yet, not a damaged row.
- **Re-key resume.** Every unlock (boot keychain, retry, passphrase, recovery) also unwraps each
  `retired` key awaiting retirement (`retired_at` is null) or still referenced by a secret.
  Even an empty secrets table may have pending permission signatures. Use the same means
  (the keychain for a `safe-storage` wrap, the passphrase or recovery passphrase just entered
  for a scrypt wrap), then finish the batches of §5.2 and retire the key. A retired key that cannot
  be unwrapped is left as it is (its rows read `vault.unreadable` without being marked) and tried
  again at the next unlock. While a pending signer cannot be unwrapped, the active key can
  open its own secrets. Permission reads follow the locked-vault rules and signing stays
  locked. Defer verification and repair until the missing signer returns, so an unavailable
  key cannot cause a false tamper reset. `vault.rekey` and a method change from `unlocked`
  finish an unfinished re-key first. Re-encryption never moves a readable row to a key it was not sealed
  under. Crash injection: `rekey.afterBatch` (tests only).
- **Delete of a held secret.** `secrets.delete` fails `secret.in_use` while the row's owner is a
  `provider`, `account`, `mcp`, `host`, `automation` or `remote`; those owners remove their secrets
  with `deleteOwned` in their own transaction.
- **Untrust before the overlay.** Until the revocation overlay of §5.14 item 1 exists (M3), a
  `folders.untrust` deletes the `trusted_folders` row directly; it still never fails on vault
  state. `folders.trust` needs an unlocked vault (`vault.locked` / `vault.unavailable`) and writes
  `mac = 'unsigned'` (R98).
- **Wrong agent.** A ref resolved by an agent other than `requested_by_agent` fails
  `secret.wrong_agent` from M1 on; `secret.request_tainted` is catalogued in M1 and thrown once
  `request_secret` exists (M3).
- **Expired form.** `secrets.submitRequested` on an expired form fails `secure_form.expired` (also
  after the sweep has moved it to `expired`); `secrets.cancelRequested` on it fails
  `secure_form.answered`. An owner's `claimForm` never writes outside the owner's transaction: a
  due form fails `secure_form.expired` and the sweep (every 60 s) expires it.
- **Redactor priming** at unlock runs inline (the 5 000 most recently used values), not on a
  worker; `resolve` called inside an owner's transaction joins it for its `last_used_at` write.
  The writes about a refusal — the `secret.origin_mismatch` audit event, and the `unreadable` mark
  of an AEAD failure — run once that transaction has ended, committed or rolled back
  (`Db.whenIdle`), so the owner's rollback on the error thrown cannot undo them, and the error
  stays the refusal's own (`secret.origin_mismatch`, `vault.unreadable`).

## 6. Failure and recovery

| Failure                                                                            | User sees                                                                                                                                                                                                                          | Recovery                                                                                             |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Linux plaintext keyring backend                                                    | vault screen "Your system has no secure key store" with **Use a passphrase** and a help link                                                                                                                                       | passphrase mode or install a keyring and restart                                                     |
| Unwrap fails (new machine, new app signature)                                      | vault "unreadable" screen                                                                                                                                                                                                          | Try again, recovery passphrase or reset (§5.2)                                                       |
| macOS asks to allow key access after update                                        | OS dialog                                                                                                                                                                                                                          | Allow → unlocked; Deny → "unreadable" screen                                                         |
| Passphrase forgotten                                                               | locked screen with **Reset vault**                                                                                                                                                                                                 | reset (native confirm), re-enter secrets                                                             |
| Wrong passphrase repeated                                                          | delay countdown                                                                                                                                                                                                                    | wait                                                                                                 |
| scrypt worker fails (memory)                                                       | locked screen error `core.internal` (retryable; storage-secrets #19)                                                                                                                                                               | free memory and retry; logged                                                                        |
| Main unavailable during unwrap                                                     | Core stays `locked`; retried on next `ready`                                                                                                                                                                                       | supervisor restarts                                                                                  |
| Secret value used by an expired OAuth token                                        | account `expired` (L16)                                                                                                                                                                                                            | reconnect                                                                                            |
| Secure Form expires                                                                | form shows "Expired"; run continues with a tool error                                                                                                                                                                              | agent may ask again                                                                                  |
| Secret ref used for another origin or agent                                        | tool error `secret.origin_mismatch` / `secret.wrong_agent`; audit event                                                                                                                                                            | none (by design)                                                                                     |
| Image host unreachable                                                             | placeholder "Couldn't load image"                                                                                                                                                                                                  | retry on click                                                                                       |
| Preview blocked by SSRF guard                                                      | link shows without preview                                                                                                                                                                                                         | none                                                                                                 |
| Row MAC invalid, row unsigned, replayed, inserted or deleted                       | inbox item naming the table and the found values; the row is reset or deleted (§5.14) and modes are capped at `ask` until reviewed                                                                                                 | review, then "Set again" through the owner's editor                                                  |
| Guardrail anchor unreadable (any platform, §5.14)                                  | "Koda can't confirm your permissions weren't rolled back"; modes capped at `ask`                                                                                                                                                   | review the list and confirm (§5.14 lifecycle)                                                        |
| Covered write while main does not answer the anchor call                           | a narrowing (kill switch, a lower mode, a flag off) or a revocation is stored in the overlay and applies at once; any other write fails `vault.locked` with `reason = 'anchor_unavailable'` (a retry toast, not the unlock screen) | retried by the user; main is restarted by the supervisor; the overlay merges at the next cache build |
| Covered write while the vault is `unavailable` or a headless Core has no vault yet | `vault.unavailable`: the passphrase card                                                                                                                                                                                           | choose a passphrase (`vault.setup`)                                                                  |
| Server-supplied URL with a scheme off the allow-list (§5.12)                       | the flow fails with its owner's error (OAuth metadata invalid, elicitation declined); nothing opens                                                                                                                                | none (by design)                                                                                     |
| Re-key interrupted                                                                 | nothing visible; mixed key ids remain readable                                                                                                                                                                                     | re-key resumes at next boot                                                                          |
| Host `vault.key` wrong owner, mode or type                                         | host row shows `vault.key_file_insecure`; runs of its installed automations are held `credentials`; pushes are refused per item and owed, the link stays up                                                                        | re-enable "Run on its own" (new key, credentials pushed again)                                       |
| Host crash during key rotation                                                     | nothing; load picks the key by `key_id` (§5.1.1)                                                                                                                                                                                   | load finishes or rolls back the rotation                                                             |
| Host entry fails under every key file                                              | `vault.host_key_mismatch` on the host card; runs needing it held `credentials`                                                                                                                                                     | the desktop re-pushes what it holds at the next link; host OAuth grants ask to re-authorise          |

## 7. Security — threat model

| #   | Threat                                                                             | Asset                                    | Control                                                                                                                                                                                                                                                                                                                                                            | Residual                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --- | ---------------------------------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T1  | Prompt-injected agent reads credentials from disk                                  | user's cloud/SSH/CLI credentials         | L09 §5.9 denylist and path checks, folder scope (L09)                                                                                                                                                                                                                                                                                                              | credentials stored in non-standard locations                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| T2  | Agent runs `env`/`printenv` to dump secrets                                        | provider/integration keys                | env built from allow-list (§5.5), no secrets in any shell env, proxy userinfo stripped                                                                                                                                                                                                                                                                             | secrets the user puts in project files                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| T3  | Injected markdown image exfiltrates data in the URL                                | transcript content                       | no direct remote loads, click-to-load, egress block (§5.8, §5.10)                                                                                                                                                                                                                                                                                                  | user clicks "Load" on a hostile URL                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| T4  | Hostile HTML artifact or MCP App calls home or reaches the app                     | renderer, data                           | opaque origin, CSP `connect-src 'none'`, egress block, no bridge for artifacts; `FRAME_BOOTSTRAP` removes WebRTC constructors and DNS hints, the renderer session proxy reaches nothing and WebRTC has no non-proxied UDP (§5.8, §5.10)                                                                                                                            | side channels via timing; DNS resolution by the device browser in the PWA; the host names of an MCP App's allowed connect list are resolved by the renderer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| T5  | Link preview or `web_fetch` used for SSRF into LAN/metadata                        | local network                            | §5.11, loopback only to the session's own ports                                                                                                                                                                                                                                                                                                                    | services on public IPs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| T6  | XSS in renderer                                                                    | `local-desktop` principal                | CSP `script-src 'self'`, no raw HTML, sandbox; native confirm for reveal/copy/reset/export/import/delete                                                                                                                                                                                                                                                           | non-destructive local-only commands are reachable                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| T7  | Pasted DevTools console attack                                                     | same                                     | DevTools disabled in packaged builds                                                                                                                                                                                                                                                                                                                               | user enabling `KODA_DEVTOOLS`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| T8  | Renderer navigated to a hostile page                                               | Node-less renderer, port                 | navigation/window handlers, port accepted only by `app://koda`                                                                                                                                                                                                                                                                                                     | none known                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| T9  | Tampering with the app bundle or `NODE_OPTIONS` injection                          | code integrity                           | fuses, ASAR integrity, signing when the signed track is on (L29)                                                                                                                                                                                                                                                                                                   | unsigned builds (R31): integrity relies on the download checksum                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| T10 | Stolen laptop, disk read                                                           | DB, blobs, secrets                       | secrets wrapped by OS keychain/passphrase; DB plaintext declared, FDE recommended                                                                                                                                                                                                                                                                                  | plaintext DB without FDE                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| T11 | Backup copied to another machine                                                   | secrets                                  | wrapped key bound to OS keychain; no passphrase or secret value, and no hash of one, in any table (§3: sensitive procedures are never in `idempotency_keys`)                                                                                                                                                                                                       | recovery passphrase guessing (scrypt cost)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| T12 | Malicious import archive                                                           | filesystem, DB, code execution           | L02 §5.10: path, link and size checks, schema-hash check, `import.sanitize` disables everything that runs or widens access (also runtime install paths, bridge pairings, host trust state; no executable bit on copied workspace files)                                                                                                                            | imported transcripts, memory and instructions are trusted afterwards                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| T13 | Malicious project config (`.mcp.json`, scripts)                                    | code execution                           | folder trust + disabled-until-reviewed (§5.13, L15)                                                                                                                                                                                                                                                                                                                | user approving without reading                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| T14 | Other local OS user                                                                | data dir                                 | 0700/0600 modes                                                                                                                                                                                                                                                                                                                                                    | administrators                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| T15 | A process running as the same OS user                                              | everything                               | for processes Koda starts unsandboxed: row MAC as tamper evidence (§5.14), per-row versions with the anchor outside `koda.db` (replays and deletions detected), unlock never signing a value above its default, and L09's per-target acknowledgement before `full-access` or `applies_unattended` on unsandboxed targets; writer waits on foreign locks (L02 §5.2) | full for malware the user runs; such a process can read the DB and transcripts; on Windows and Linux it can also unwrap the key, re-sign rows and rewrite the anchor (stated in the acknowledgement). Decision inputs that are not covered (core5#8): `session_taint`, `tainted_files`, `guardrail_first_use`, `guardrail_recipients`, `run_budget_extensions`, `run_urls`, `budget_state` (L09 §2.3–§2.4, §5.19), `integration_account_agents` (L16), the `mcp_tools` annotations from which an `mcp` tool's declared classes are recomputed (L15 §5.7, L08 §5.3 step 3; the stored `tool_definitions.classes` is a cache for listing only, core-runtimes-tools #6) and unmerged `guardrail_narrowings` rows (narrowings and revocations); such a process can untaint a session, remove a first-use or new-recipient ask, add a run-budget extension or drop a narrowing made while locked before the Core reads them. Within one process the decision cache never lowers a taint state or an applied narrowing and never raises a run's extension total on a re-read; only `/clear`, `clearFileTaint` and an answered `budget` approval change them (L09 §5.19) |
| T16 | Secret leaks into logs/events/crash files                                          | secrets                                  | redactor (§5.6) primed at unlock and in streaming mode for live output, `sensitive` procedures (never logged and never stored in `idempotency_keys`, §3), lint + scan test of every table and a backup                                                                                                                                                             | transformed secrets                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| T17 | Remote device or web page abusing the API                                          | everything                               | principals and access tags (L01 §5.9), reveal and Secure Form submit never remote; server auth in L24                                                                                                                                                                                                                                                              | see L24                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| T18 | Compromised dependency (npm)                                                       | everything                               | lockfile, pinned versions, `onlyBuiltDependencies`, review of native deps (L29)                                                                                                                                                                                                                                                                                    | supply-chain compromise of a pinned version                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| T19 | Injected agent phishes a credential with `request_secret` and replays it elsewhere | user credentials                         | `host` required and shown, refused when tainted, refs bound to the agent and to `allowed_origins` (§5.4)                                                                                                                                                                                                                                                           | user typing a real password for a host the attacker controls                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| T20 | Agent-rendered block used as a network beacon                                      | transcript content                       | §5.10: remote resources only for allow-listed hosts; `render_block` with a URL is class `network`                                                                                                                                                                                                                                                                  | allow-listed hosts that log requests                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| T21 | Dropped or picked file paths forged by a compromised renderer                      | user files                               | path grants (§5.8) for every command that takes a user path: L14 `uploads.fromPaths`, L02 `storage.export`, `storage.inspectImport` (then `archiveId` for `storage.import` / `storage.importAgents`), L13 `knowledge.addFolder` / `knowledge.addRepo`, L10 `agents.importStage`, L12 `skills.importStage`                                                          | none known                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| T22 | Someone with the host user's or an administrator's access reads the host vault     | credentials pushed to an autonomous host | second, opt-in credential store outside the desktop vault (§5.1.1, L24b §5.33.3): opt-in per host with the risk stated, key file 0600 / user-only DACL checked at every load, AAD binding, per-automation scope, audit, removal on disable/forget; nothing on §5.5's never-passed list is ever pushed                                                              | full for that account and for administrators; accepted at opt-in                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| T23 | A compromised host keeps a website password filled into a host browser             | `login` entries with "Allow on hosts"    | off by default, local-only switch with `computer.vault_on_host_risk` (§5.3); the host can only request a fill (`home.vault.requestFill`), the desktop checks grant, switch and frame origin and asks on the desktop; one field value per fill with a 30 s expiry; TOTP as the current code, never the seed                                                         | full for the one value of an approved fill on a host the attacker controls                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| T24 | A server-supplied URL opens a local file, a share or a protocol handler            | user's machine                           | one external-URL allow-list for every URL opened in the OS browser (§5.12): `https:`, `http:` only on loopback for server-supplied URLs; checked by the owner and again by main                                                                                                                                                                                    | a hostile `https:` page the user then interacts with in the browser                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

## 8. Performance

| Budget                                                  | Target                                       |
| ------------------------------------------------------- | -------------------------------------------- |
| Vault unwrap at boot (safeStorage)                      | ≤ 150 ms p95                                 |
| Passphrase unlock (scrypt N=2^17)                       | 0.3–1.0 s, on a worker thread                |
| Redactor priming at unlock (5 000 secrets)              | ≤ 1 s on a worker; never blocks `ready`      |
| Decrypt one secret                                      | ≤ 0.1 ms                                     |
| Row MAC compute or verify                               | ≤ 0.05 ms                                    |
| Redactor on a 64 KiB tool output with 100 known secrets | ≤ 2 ms                                       |
| `koda-img` cache hit                                    | ≤ 5 ms                                       |
| Link preview                                            | ≤ 8 s hard, async; never blocks message send |

## 9. UI mapping

| UI                                                               | Change                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Providers add/edit key (`features/providers/store.ts` `saveKey`) | opens a `ui` Secure Form (`secrets.createForm`), then `providers.addCredential({ secretFormId })` (L04); the store never keeps the key; `maskedKey` = hint                                                                                                                                                                                                                                               |
| Integrations MCP dialog env rows (`McpServer.env`)               | new shape §5.3; secret rows write-only with "Replace"                                                                                                                                                                                                                                                                                                                                                    |
| Chat `form` block                                                | fields with `kind: 'secret'` rendered as Secure Form with agent, run and target origin; values never stored in `chat-store`; on a paired device "Enter this on your computer"                                                                                                                                                                                                                            |
| Chat images/cards/link blocks, markdown `img`                    | placeholder + "Load once"/"Always load from host"                                                                                                                                                                                                                                                                                                                                                        |
| Settings → Privacy & data → Vault                                | Protection: the method (`vault.status`), and who opens it (`vault.setup`) · Recovery passphrase: set, change, remove · Rotate key: asks for the passphrases that wrap the old key, or goes on without the recovery one (`dropRecovery`). A vault that is closed is opened from the same place. Not on a phone (R5557)                                                                                    |
| Settings → Privacy & data → Security log                         | `audit.list` with a title for every audited event (`securityLog.event.<name>`), the person, agent or device that did it, and what it was about by name. "Export as CSV" saves all pages. Not on a phone (R5557)                                                                                                                                                                                          |
| Settings → Permissions & safety → Trusted folders                | `folders.list`; "Stop trusting" → `folders.untrust`                                                                                                                                                                                                                                                                                                                                                      |
| Settings → Privacy & data                                        | Image hosts list                                                                                                                                                                                                                                                                                                                                                                                         |
| A closed vault                                                   | Koda asks by itself, on every page: a dialog for `locked` (passphrase, with the wait after five wrong ones) and `unreadable` (try the keychain again, the recovery passphrase, reset). "Later" leaves a line that opens the dialog again. `unavailable` shows only the line, because nothing is lost yet; it asks for a passphrase. A phone shows none of them, because it never opens the vault (R5557) |
| A folder outside the workspace folder                            | `folder.untrusted` → a dialog with the path on the disk and the configuration files found there. "Trust and save" → `folders.trust`, then the change is saved (L10 §5.5, R5557)                                                                                                                                                                                                                          |
| `src/main/index.ts`                                              | all of §5.8–5.9                                                                                                                                                                                                                                                                                                                                                                                          |
| `src/preload/index.ts`                                           | `grantDroppedFiles` (§5.8)                                                                                                                                                                                                                                                                                                                                                                               |
| `src/renderer/index.html`                                        | CSP meta updated to §5.8 for the web build (remove `ws:` from `connect-src`)                                                                                                                                                                                                                                                                                                                             |

View type changes (R18, applied by the coordinator with M1): `McpServer.env` shape of §5.3;
`LinkPreview.image`/`favicon` become `koda-blob://` URLs; `FormField.kind` gains `'secret'` (L08
§9.3); a `form` block with secret fields carries the `sfm_` id and `targetOrigins`.

## 10. Acceptance criteria

Every criterion runs on `linux-ci` unless tagged otherwise (core#42).

1. With a fake `safeStorage` reporting `basic_text`, creating a secret fails with
   `vault.unavailable` and nothing is written to `secrets` or `vault_keys`.
2. A secret written and read back round-trips; its row contains no plaintext bytes of the value.
3. Swapping the `ciphertext` and `nonce` of two `secrets` rows makes both reads fail (AAD binding).
4. Unwrapping with a different fake keychain puts the vault in `unreadable`; `retryKeychain` with
   the fake now allowing unlocks it; entering the recovery passphrase unlocks it; `vault.reset`
   marks every secret `orphaned`.
5. `vault.rekey` interrupted after the first batch (fault injection) leaves all secrets readable
   and all MAC'd rows valid; the next boot finishes it and retires the old key. In passphrase
   mode, `vault.rekey { passphrase }` then a restart unlocks with the same passphrase; without
   `passphrase` it fails `rpc.invalid_input` and with a wrong one `vault.wrong_passphrase`, changing
   nothing. With a recovery wrap set, `vault.rekey` without `recoveryPassphrase` or `dropRecovery`
   fails `rpc.invalid_input`; with it, the vault later unlocks by recovery passphrase from
   `unreadable`; with `dropRecovery`, `vault.status.recoverySet` is false. Off macOS the anchor
   decrypts under the new key after the old key is retired (storage-secrets #5, #12).
6. `secrets.reveal` from a `device:` principal fails with `rpc.forbidden`; for an OAuth token it
   fails with `secret.not_revealable`; a successful reveal writes a `secret.revealed` audit event
   with no value; a sixth reveal in a minute fails with `rpc.rate_limited`.
7. Reveal does not return a value when the native confirm (fake) answers no. The real Touch ID
   prompt is checked by hand (`manual`).
8. A Secure Form submission stores the values as secrets, the run receives only refs, and a search
   of every table of `koda.db`, of a backup taken afterwards and of the logs for the values finds
   nothing (see #46).
9. Two concurrent `secrets.submitRequested` calls: exactly one succeeds, the other gets
   `secure_form.answered`; the same call from a `device:` principal fails `rpc.forbidden`.
10. A shell tool spawned with `AWS_SECRET_ACCESS_KEY`, `GITHUB_TOKEN`, `SSH_AUTH_SOCK` and
    `HTTPS_PROXY=http://u:p@proxy:8080` in the Core's env runs `env`: the output contains none of
    the first three, `HTTPS_PROXY=http://proxy:8080`, and `TMPDIR` equal to the run temp dir.
11. File tool reads of `~/.ssh/id_ed25519`, the data dir, and a symlink inside the worktree pointing
    to `~/.aws/credentials` all fail with L09 §5.9's denial codes (integration test of T1).
12. The packaged app's fuses match §5.8 (read back with `@electron/fuses`; `package-smoke` job on
    `linux-ci`, `macos-ci` and `windows-ci`).
13. The renderer cannot load `https://example.com/x.png` (request cancelled by the session handler,
    checked in the Electron e2e suite).
14. Shared with L08 (core#14): a markdown image, a `render_block` card with an `og:image`, and a
    link block to a non-allow-listed host render the placeholder, and the Core makes no network
    request (fake `net.guardedFetch` records none) until "Load once" or "Show preview" is clicked;
    the `render_block` call is classified `network`. An allow-listed fixture host answering 302 to
    another host produces no second request and the placeholder naming the new host; a URL on a
    `default` row is fetched without its query string and one outside the row's path prefix gets
    the placeholder (storage-secrets #8).
15. An HTML artifact running `fetch('https://example.com')` fails; `window.parent.document` access
    throws; `top.location = …` is blocked. Electron e2e with a packet spy (storage-secrets #7): an
    artifact and an MCP App frame that create an `RTCPeerConnection` with a STUN URL, and one that
    carries a `<link rel="dns-prefetch">` and a `preconnect` hint, cause no DNS query and no packet;
    in both frames `typeof RTCPeerConnection` is `'undefined'`; the document in the device renderer's frame
    starts with `FRAME_BOOTSTRAP` (text comparison).
16. `links.preview` rejects `http://127.0.0.1`, `http://169.254.169.254`, `http://[::1]`, a host
    resolving to `10.0.0.5`, and a public URL redirecting to a private address; each consumer of
    §5.11 applies its own redirect count, timeout and size cap. Hosts resolving to
    `[64:ff9b::a00:5]`, `[2002:a00:5::]`, `192.0.0.8`, `198.18.0.1` and `240.0.0.1` are refused;
    with a fake `HTTPS_PROXY` the proxy receives `CONNECT <checked IP>:443` with the name as SNI, and
    a proxy that refuses IP targets makes the fetch fail `net.ssrf_blocked` (storage-secrets #16).
17. `web_fetch` to `http://127.0.0.1:<p>` succeeds when `p` is held by a shell job of the same
    session, and fails `net.ssrf_blocked` for a port held by another session, by Koda's remote
    server, or by no Koda-started process.
18. `window.open('https://x')` from the renderer opens the system browser and no Electron window;
    `will-navigate` to `https://x` is prevented.
19. Every `Permission` request other than clipboard write and audio-only media is denied.
20. Trusting `/`, `~` or the data dir fails with `folder.forbidden`; untrusting a project stops a
    running file tool's next call with L09's outside-scope denial.
21. Logs and events produced by the Core integration suite contain none of the fixture secret
    values (scan test); after a restart and unlock, a secret printed by a tool before any use of it
    is redacted.
22. From `locked` (passphrase mode), `vault.reset` with native confirm yes reaches `unlocked` with
    every secret `orphaned`; with confirm no, nothing changes.
23. Passphrase setup and unlock run scrypt with `maxmem` 256 MiB on a worker thread and succeed
    with N=2^17 (no `ERR_CRYPTO_INVALID_SCRYPT_PARAMS`).
24. `request_secret` without `host` fails input validation (`tool.invalid_input`, the tool
    layer's code for a model-supplied argument, L08 §6; not `rpc.invalid_input`, which is the RPC
    boundary's); from a tainted run it fails
    `secret.request_tainted`; a ref it produced, used by another agent, fails `secret.wrong_agent`;
    used by `browser_fill_secret` on a page whose field frame origin is not in `allowed_origins`,
    it fails `secret.origin_mismatch` and fills nothing.
25. A git `fetch` to an SSH remote spawns with `SSH_AUTH_SOCK` and `GIT_SSH_COMMAND` containing
    `BatchMode=yes`; an agent shell spawned in the same run has neither.
26. A `guardrail_rules` row inserted by a foreign connection without a valid MAC is deleted before
    any decision uses it and produces one `row_mac.invalid` event (`cause = 'inserted'`,
    `action = 'deleted'`); the same for `trusted_folders`.
27. `koda:grant-dropped-files` with a path not obtained from a dropped `File` cannot be redeemed: a
    token is single-use, bound to its client and rejected after 10 min with `path.grant_invalid`.
28. Headless `koda-core vault init --key-file` is refused (unknown option); `vault init` creates a
    passphrase-wrapped key and no `vault.key` file exists in the data directory, nor in
    `~/.koda/n/<ns>/` of a host without "Run on its own".
29. On an unsigned macOS build, a fake keychain that denies access after an update leads to the
    `unreadable` screen with Try again, recovery and reset; the real OS prompt is checked by hand on
    each unsigned release (`manual`, `macos-ci` for the fake).
30. Row-MAC lifecycle (core3#7, core4#1): a fresh database before the first unlock applies the
    seeded budgets and no allow rule, and after unlock every seeded row verifies with no inbox
    item; an `agents` row edited by a foreign connection to `perm_mode = 'full-access'`,
    `perm_send = 1`, `perm_mac = 'unsigned'` boots, after unlock, as `ask` and `perm_send = 0`,
    signed, with one `row_mac.invalid` audit event carrying the found values and every effective
    mode capped at `ask` until review; an `unsigned` `allow` rule or `runtime_full_access_acks`
    row outside the reset case is deleted at unlock (an `ask` rule is kept and signed, core5#11); `agents.update` raising a mode while the vault is `locked` fails
    `vault.locked`, and lowering it succeeds as a `guardrail_narrowings` row merged and signed at unlock; importing an archive whose
    `guardrail_rules` contain an allow rule and whose `integration_grants` say `write`,
    `ask_first = 0` yields no rule, default grants and, after unlock, valid MACs on the defaults
    only with no cap; restoring a backup made on another machine behaves as the import;
    `vault.reset` applies the registry's reset actions (grants deleted, defaults or the narrower
    found values kept) and never re-signs a row as found.
31. Host vault (R62): enabling autonomy on a fake host creates `vault.key` with mode 0600; an entry
    written under ref A does not decrypt when its row is copied to ref B or another namespace; a run
    of automation X gets an entry scoped to X and not one scoped only to Y; making the key file
    group-readable (or replacing it with a symlink) makes the next load fail with
    `vault.key_file_insecure` and holds the next run of an installed automation `credentials`; while
    in that state a `hostlink.vault.put` is refused with `vault.key_file_insecure`, nothing is stored
    and the link is not dropped (hosts-b #5); disabling autonomy removes the
    rows and the file. The Windows DACL check runs on `windows-ci`.
32. A `guardrails.*` setting row and a `runtime_full_access_acks` row changed by a foreign
    connection without a valid MAC are reset (setting at the narrower of found and default,
    acknowledgement deleted) and each produces one `row_mac.invalid` event.

33. "Allow on hosts": `secrets.setAllowOnHosts` from a `device:` principal fails `rpc.forbidden`;
    on an `api-key` entry it fails `secret.kind_not_host_allowed`; on a `login` entry it shows the
    `computer.vault_on_host_risk` confirmation through the fake `os.confirm` and writes one
    `secret.updated` audit event; a fake host run's `browser_fill_secret` gets the value only
    while the flag is on and fails `computer.secret_not_on_host` otherwise.
34. A `token` entry owned by `computer` is listed with `revealable = false`; `secrets.reveal` on it
    fails `secret.not_revealable`; `secrets.deleteOwned('computer', 'wayland-portal')` removes it.
35. The `koda-frame:` response header and the device renderer's frame meta element are both equal
    to `frameCsp(domains)` for the same declared domains; with none, the text contains
    `connect-src 'none'`.
36. Freshness (core4#2, R74): copy a `runtime_full_access_acks` row and `guardrail_state` (with
    their MACs), revoke the acknowledgement, then write the copies back with a foreign connection:
    at the next load the acknowledgement is detected as `replayed` (anchor `stateHash` and
    `row_versions` mismatch), deleted, and covers nothing; the same with an allow rule deleted since
    the copy and with an `agents` row whose mode was lowered since. Deleting an `ask` rule row with
    a foreign connection is reported `deleted` and caps every mode at `ask`. `[macos-ci]` runs the
    same with the Keychain anchor (fake keychain on `linux-ci`).
37. Anchor crash safety: fault injection after write-protocol step 1 and after step 2 both boot
    with no integrity failure; a restart after step 1 alone leaves the previous rows valid. With a
    fake bridge that answers `vault.anchorWrite` after 50 ms (storage-secrets #3), an
    `approvals.answer` with "Always allow" calls `prepareCovered` before its `db.write`, the
    `db.write` callback never awaits (driver spy), and another command's write issued during the
    50 ms commits outside the covered transaction; a ticket whose stored epoch changed makes
    `rowMac` fail `db.conflict` and the command's retry succeeds.
38. Registry (core4#3): the static test lists every table with a `mac` or `perm_mac` column and
    fails when one is missing from `COVERED_ROWS`; `import.sanitize` on a fixture archive with a
    `runtime_full_access_acks` row, an accepted `runtime_disclosures` row, an `unsandboxed_targets`
    row and a widened `guardrails.denylistExtra` produces no acknowledgement, no disclosure, no
    target, the default setting, no `guardrails.integrity_failed` cap after unlock, and
    `guardrails.reviewIntegrity` offers no option to accept a found value.
39. Same-machine restore of a backup taken before an allow rule was deleted shows that rule in the
    native confirm; with No nothing changes; with Yes the rule is restored, signed with a new
    version, and the next load reports nothing.
40. Host vault rotation (core4#15): crash injection after step 1, step 2 and step 3 each boots with
    every entry readable; an entry whose key file is gone gives `vault.host_key_mismatch`, holds the
    next run of its installed automation `credentials`, and after the fake desktop links the entry
    is pushed again with no user action, while a host OAuth grant becomes `needs_reauthorize`.
41. Host vault fill (R79, edge4#5): a fake host's `home.vault.requestFill` for an entry without
    "Allow on hosts" fails `computer.secret_not_on_host`; with it, a `frameOrigin` outside
    `allowed_origins` fails `browser.credential_origin_mismatch` without an approval, and the audit
    event names `secret.origin_mismatch` (R4483); a matching one creates an
    approval on the desktop and, on Allow, one `hostlink.runs.credentials` message with one field;
    a TOTP field sends a 6-digit code and the seed canary never appears in any link message; the
    snapshot of the filled page reads `[filled:password]` on the host, and the mirror does not have it.

42. Locked narrowings (core5#1): with a passphrase vault locked, `guardrails.engageKillSwitch`
    succeeds, writes one `guardrail_narrowings` row and no covered row, and decides `killed` at once;
    kill the Core, boot, unlock → the switch is engaged, signed, the overlay row is gone, every rule
    is still present and no `row_mac.invalid` or integrity report exists. With main not answering
    `vault.anchorWrite` (fake, unlocked), engaging takes the same path and merges once main answers.
    An overlay row that says `perm_mode = 'full-access'` for an agent signed at `ask` decides as
    `ask` and merges as `ask`.
43. Reset marker (core5#1): a database edited by a foreign connection into the import shape (every
    covered row `unsigned`, `guardrail_state` `unsigned` with `row_versions = {}`) without the
    anchor's `reset` marker is a full failure: grant rows deleted, modes capped at `ask`, one
    `row_mac.invalid` per row; an `ask` rule and a per-agent budget of $1 signed before the edit are
    reported, not silently returned to defaults. A real import of the same rows with the marker
    boots with no cap and no report above `debug`. Copying an `allow` rule with its old MAC back
    after it was deleted and setting `guardrail_state.mac = 'unsigned'` deletes the rule and caps.
44. Registry actions (core5#7, #11): `import.sanitize` of an archive holding a per-agent `agent-day`
    budget of $1, an `ask` rule, an `allow` rule, a `local` `unsandboxed_targets` row with
    `allow_unsandboxed = 0` on `win32`, and a disabled `tool_definitions` row keeps the $1 budget,
    the `ask` rule (signed at unlock), the target at 0 with `ack_at` NULL and the tool disabled,
    deletes the `allow` rule, and caps nothing after unlock. A fresh `win32` database has no
    `unsandboxed_targets` row, decides the local target as `allow_unsandboxed = 1`, and its first
    unlock produces no report.
45. `mcp-oauth` (edge5#8, storage-secrets #11, integrations #7): a fixture MCP server whose
    protected-resource metadata names `https://169.254.169.254/` as its authorization server fails
    with `net.ssrf_blocked`, no request leaves and no confirmation is offered; an `http://`
    metadata URL and a redirect are refused; a loopback server whose metadata URLs share its
    user-configured origin is not blocked. An authorization server on port 8443, one on a private
    address and one at `https://10.0.0.5:8443/` (both rules fail) send nothing before the confirmation and stop at L15's issuer-confirmation step; after
    `mcp.confirmAuthIssuer` the flow completes and the origin is stored on that server only (a
    second server with the same issuer is still refused).
46. Sensitive procedures (storage-secrets #1, BLOCKER): `secrets.reveal`, `secrets.copy`,
    `vault.setup`, `vault.unlock`, `vault.setRecoveryPassphrase`, `vault.rekey`, `secrets.set` and
    `secrets.submitRequested`, each called with an `idempotencyKey`, leave no `idempotency_keys`
    row; a repeat with the same key is executed (or refused by its own rule, `secure_form.answered`,
    `db.conflict`), never replayed. Afterwards a byte scan of every table of `koda.db`, of its WAL
    and of a backup taken then finds neither the fixture values nor the SHA-256 of the canonical
    input of any of these calls. A static test fails when a procedure whose Zod input or output
    contains a field typed as a secret value or passphrase is not marked `sensitive`.
47. Vault never left uninitialised (storage-secrets #2): a fresh desktop database with a secure fake
    backend and no secret stored reaches `unlocked` at boot, trusts a folder and creates an allow
    rule; the same after `storage.import`; with a `basic_text` fake, `folders.trust` fails
    `vault.unavailable`; `vault.setup { method: 'safe-storage' }` after the boot step is a no-op.
48. Restore branches (storage-secrets #4): a restore chosen from the migration-failure dialog with a
    locked passphrase vault takes the foreign branch: it boots with no allow rule, the backup's
    `ask` rules kept, no cap, no `row_mac.invalid`, and `storage.lastImportReport` with
    `source = 'restore'` lists the reset grants; the same with an unreadable current database.
    With the vault unlocked and every row verified, every covered row of the backup gets a new
    version, not only the wider ones.
49. Revocation overlay (storage-secrets #13): with a passphrase vault locked, `folders.untrust`
    succeeds, the folder is untrusted at once, and after unlock the row is gone with no
    `row_mac.invalid`; deleting an allow rule and an MCP sync dropping a tool row while main does
    not answer the anchor call behave the same; deleting the overlay row with a foreign connection
    before unlock restores only the row as it was signed.
50. Anchor unreadable (storage-secrets #12): off macOS, a deleted `guardrail.anchor` value and a
    seed whose fake anchor write fails both reach the "Anchor unreadable" row (cap at `ask`); the
    confirmation shows the "stricter settings may have been removed" text even with an empty list.
51. External-URL allow-list (integrations #6): `isOpenableExternalUrl` refuses `file:///tmp/x`,
    `smb://h/s`, `javascript:alert(1)`, `data:…`, a custom scheme, `https://u:p@h/` and, for
    `server`, `http://example.com`; it accepts `https://h/` and `http://127.0.0.1:8080/` for
    `server`, and also `http://example.com` and `mailto:` for `link`. A fixture authorization server
    whose `authorization_endpoint` is `file:///tmp/x` fails the flow and the fake main receives no
    `os.openExternal` call; main's `os.openExternal` refuses a disallowed URL sent directly with
    `net.blocked_scheme`.
52. Vault contract (storage-secrets #19): `vault.reset` from `unlocked` and `vault.setup` from
    `locked` fail `vault.invalid_state`; `vault.setup { passphrase }` from `unlocked` re-wraps the
    key (same `keyCreatedAt`, secrets still readable, the new passphrase unlocks after restart);
    a covered write with the fake bridge silent fails `vault.locked` with
    `reason = 'anchor_unavailable'`; after five failed unlocks and a restart the sixth attempt is
    still delayed; a reset leaves orphaned rows with a zero-length `ciphertext` and the new
    `key_id`; a `secrets` row whose AEAD fails under its key reads as `status = 'unreadable'`.
53. Environment (storage-secrets #18, core-runtimes-tools #1): the static test of §5.5 passes and
    fails for an unlisted name added to a fixture spawn; a Koda git call spawns with `GIT_ASKPASS`,
    `SSH_ASKPASS` and `GIT_PROXY_COMMAND` present and empty (L08 §5.12); a browser driver spawn has
    `PLAYWRIGHT_BROWSERS_PATH`.
54. Redaction (storage-secrets #22, core-runtimes-tools #11): a `login` entry's password echoed by a
    tool is replaced, its user name and its JSON text are not primed; a shell call that prints a
    vault value split across two output chunks shows `[secret:<label>]` in the live delta, the
    ring file and `shellJobs.output`; a `row_mac.invalid` for `guardrail_state` with 5 000 covered
    rows fits in 16 KiB.
55. Frames and navigation (storage-secrets #15): a `koda-frame:` and a `koda-artifact:` iframe
    load (first navigation allowed) and a second navigation of either is prevented; an MCP App
    frame's `https:` request to a host in its allowed connect list reaches the fake server, and the
    same request to an unlisted host, to an IP literal or from an artifact frame is cancelled.
56. `push` consumer (code-remote-release #14): a send to a device endpoint resolving to loopback or
    to `10.0.0.5` fails `net.ssrf_blocked`; a redirect is not followed; a response over 4 KiB is cut.
57. Path grants (storage-secrets #20, agents-data #20): `storage.export`, `storage.inspectImport`,
    `knowledge.addFolder`, `knowledge.addRepo`, `agents.importStage` and `skills.importStage` given
    a plain path fail `rpc.invalid_input`, and given a forged or reused token fail
    `path.grant_invalid`; `storage.import` with an `archiveId` minted for another client fails
    `path.grant_invalid`; `knowledge.addFolder` with a folder grant reads a file under the folder
    and skips a symlink inside it that points outside the folder.
58. Topics (storage-secrets #23): `vault.unlock` publishes `vault` and, with an orphaned provider
    secret re-entered, `providers`; a client subscribed to `vault` sees `folders.trust` and
    `media.addHost`.
59. Locked vault and `ask` rules (guardrails #14): with the vault locked, an `ask` rule on a `read`
    tool asks, an `allow` rule on the same tool does not apply, and modes stay capped at `ask`.
60. The picture of a service's item is loaded from a host of the service and from no other. One that
    is missing, late or no image leaves its placeholder, and the answer does not wait for it.

## 11. Open contract additions

Everything below is in the code since the freeze of M11 (checked name by name on 31 December 2026). The
list stays as the record of where each part came from. What could not be verified against a vendor or a
real machine is in `docs/testing/verify-log.md`. A new request goes here until its owner has taken it.

Requests other documents made of this one are applied: L13 `knowledge-link` row, L15 MCP App
frames, MCP temp dirs and the one frame CSP, L20 git and sign-in terminal rows, L23 "Allow on
hosts" and the Wayland restore token (§5.3), L24 `remote.relay_room_key` and the frame CSP constant,
L24b host vault threat row and the vault-fill protocol (§5.3, R79), L09 row MACs (§5.3, §5.5,
§5.10, §5.11, §5.14, §7). Round 6 (R74, core4#1–3, #15): unlock never signs as found, per-row
versions and the anchor, the covered-row registry, crash-safe host key rotation. Requests of
round 6 answered by their owners: L01 §3.6 carries `vault.anchorRead`/`vault.anchorWrite` and L29
§5.2 builds the `koda-keychain` addon; L10 §2, L16 §2.2 and L26 §2.1 register their `COVERED_ROWS`
entries (the `mac` value embeds `ver`, so no version column is added, R84); L24b §5.28 step 3
carries the owed `vault.host_key_mismatch` report and L24b §3.2 `home.vault.requestFill`. Round 7
(review 05: core5#1, #2, #7, #8, #11, edge5#8): the narrowing overlay `guardrail_narrowings`, the
sealing step that writes the anchor with a `reset` marker, `row_versions` never rebuilt from rows as
found, `unsandboxed_targets` and `tool_definitions` as `default` entries, kept `ask` rules and lower
per-agent budgets, the uncovered decision inputs in T15, and the `mcp-oauth` consumer (L15 §5.8
applies it). Round 8 (review 06): sensitive procedures never stored in `idempotency_keys` (§3), the
vault created at first boot (§4.1), the split write port (§3.1, §5.14), restore branches,
revocation overlay, platform-neutral anchor residual and outcomes (§5.14), re-key and change of
passphrase (§3, §5.2), the frame bootstrap and renderer session rows (§5.8, §5.10), redirect and
path-prefix rules of the image proxy (§2, §5.10, §5.11), the SSRF address, proxy, header and `push`
rows, confirmed authorization-server origins (§5.11), the external-URL allow-list (§5.12), the
environment additions (§5.5), streaming redaction (§5.6), path grants for every user path (§5.8,
T21). Round 8 requests to other documents were answered by their owners in the closing pass: L01
§3.2, §3.6, §5.10 and §11 (sensitive rule linking §3; `os.openExternal { url, source }`;
`vault.anchorDelete`; row MAC at M3), L30 §5.4 rule 1, L15 §5.8, §5.11, §5.13, L16 §5.1, §5.10,
L14 §5.9, L24 §5.10, §5.12, L20 `code.trustProject`, L26 §4.1, L08 §3.3 and §5.6
(`redactor.stream`), L09 §5.19, and the covered-row owners (L05, L08, L09, L10, L16, L26) through
`vault.prepareCovered` + `vault.rowMac(…, tx, ticket)`.

### Contracts (coordinator, at the owning milestone)

- Frozen: secret kind `token` and owner kind `computer` with contract 0.10; the codes
  `vault.key_file_insecure`, `vault.host_key_mismatch` and `secret.kind_not_host_allowed`, the
  procedure `secrets.setAllowOnHosts` and `allowOnHosts` in `secrets.list` with contract 0.11.
- `src/contracts/security/frame-csp.ts` with `frameCsp` and `ARTIFACT_CSP` (§5.10), M4.
- Open (M1 implementation, §5.15): error code `secret.wrong_agent` in the catalogue (listed in
  §3.3, used from M3); an optional `passphrase` on `vault.reset` so a vault without a secure OS
  key store can be reset to a passphrase-wrapped key.
- Schema (M3, with the row MAC): table `guardrail_narrowings` (§2); `tool_definitions.mac` (L08
  §2.1). Until M3 the `mac` columns of covered rows hold `'unsigned'` and nothing verifies them;
  the M3 migration runs the seed sealing step of §5.14 once over the rows written by earlier
  development builds (no build is released before M11, so no shipped data takes this path; R98). Schema (M1): `media_allowlist.path_prefix` (§2).
- Error code `vault.invalid_state` and `params.reason` of `vault.locked` (§3.3), M1;
  `vault.rekey` input (§3), M1.
- `src/contracts/security/external-url.ts` with `isOpenableExternalUrl` (§5.12), M1;
  `FRAME_BOOTSTRAP` in `frame-csp.ts` (§5.10), M4.
- Strings: `media.always_load_host_wide`, `vault.rekey.drop_recovery`,
  `storage.confirm.restore.detail`, `guardrails.anchor_unconfirmed.stricter_removed`,
  `mcp.oauth.private_issuer_risk` (L15).
- Events `row_mac.invalid` (new payload), `guardrails.anchor_unconfirmed`,
  `vault.host_key_mismatch` in L18 §2.6 (M1, M10).
- Strings in `en.json`/`pt-BR.json`: `guardrails.unsandboxed.ack` states the Windows/Linux
  residual (T15); `computer.vault_on_host_risk` (§5.3); `guardrails.anchor_unconfirmed.*`.
