# L26 — Settings, profile and first run

## 1. Purpose and scope

Covers the local profile (there is no account), the registry of every setting key in the
application (R26: this document is the only place a key is declared), how settings are stored,
validated, synchronised and applied, the first-run onboarding flow with a real provider
connection, keyboard shortcuts, language and region, privacy, backup and restore entry points,
updates, the login item and the About section.

Not covered (referenced): the mechanics of export, wipe, backup and restore (L02), secret storage
and vault setup (L03), provider connection and test (L04), runtime flags' disclosure (L05),
starter-team creation and the workspace lead's behaviour (L10), memory clearing and the embedding
model (L11), Git profiles and Git rows' effects (L20), notification delivery (L25), the update
and crash-report machinery (L29), the renderer cache (L30), remote access and hosts behaviour (L24,
L24b), computer-use behaviour (L23). Those documents own what a key **does**; this document owns
the key's name, scope, schema, default, policy and storage.

Screens served: `/settings/:section` (every section of `docs/spec/13-settings.md` plus the new
sections below), `/welcome` (`docs/spec/14-inbox-onboarding.md`), the sidebar user menu (profile,
theme, language, shortcuts, sign out), the status bar (reads `usageDisplay`, `statusBarDetail`).

## 2. Data model

### 2.1 `settings` — workspace scope

| Column       | Type    | Null | Default | Notes                                                                                                                                                                                                                                                                                                |
| ------------ | ------- | ---- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `key`        | TEXT    | no   | —       | PK; dotted name from the registry (§5.1)                                                                                                                                                                                                                                                             |
| `value`      | TEXT    | no   | —       | JSON, validated by the key's Zod schema                                                                                                                                                                                                                                                              |
| `updated_at` | INTEGER | no   | —       |                                                                                                                                                                                                                                                                                                      |
| `updated_by` | TEXT    | no   | —       | principal                                                                                                                                                                                                                                                                                            |
| `mac`        | TEXT    | yes  | —       | row MAC over `(key, value, ver)` (L03 §5.14, per-row version) for `guardrails.*` keys only, written through the path its Policy column names (§5.1), always as a covered write (a widening only while the vault is unlocked); `unsigned` after seed, import or vault reset; null for every other key |

Every read, including the workspace part of `settings.all` and the previous value used to
decide a write, goes through the same verification and narrowing as the policy engine. This
includes keys with only an overlay or with a deleted, previously verified row, and applies before
vault setup too. A key without a row, overlay or verified predecessor has its registry default. A `guardrails.*` row is never signed as found
(R74): a row that is `unsigned`, fails its MAC or is replayed (its version is not the one in
`guardrail_state.row_versions`) is reset to the narrower of the found value and the registry
default, signed, and reported with `row_mac.invalid` (L03 §5.14, L09 §2.5, §5.19). Writing a
`guardrails.*` key that widens it while the vault is not `unlocked` fails with `vault.locked`, also
for `settings.set`; a narrowing (a longer denylist, a lower limit) is written to L03's overlay
`guardrail_narrowings`, applies at once and is merged and signed at the first cache build while
unlocked (L03 §5.14 item 1). A signed write follows L03 §5.14's write protocol: `vault.prepareCovered`
is awaited before the `db.write` and `vault.rowMac(…, tx, ticket)` signs inside it (a stale ticket
fails `db.conflict` and the command retries, L03 §3.1). These rows are the `COVERED_ROWS` entry `settings` rows
`guardrails.*` (L03 §5.14 registry, kind `default`, `narrower` per key as L09 §2.5 orders it, the
compiled defaults of §5.1). `import.sanitize` resets every `guardrails.*` row to the narrower of
the imported value and its registry default as `unsigned` (L02 §5.10), and the next unlock signs
that value, never a wider imported one. Rows are written only when the value differs from
the default, so changing a default in a release reaches users who never touched it.

### 2.2 `device_settings` — per device

| Column       | Type    | Null | Default | Notes                                                                         |
| ------------ | ------- | ---- | ------- | ----------------------------------------------------------------------------- |
| `principal`  | TEXT    | no   | —       | `local-desktop` or `device:<dev_id>`; FK-like (device rows deleted on revoke) |
| `key`        | TEXT    | no   | —       | registry key with scope `device`                                              |
| `value`      | TEXT    | no   | —       | JSON                                                                          |
| `updated_at` | INTEGER | no   | —       |                                                                               |

PK `(principal, key)`. A paired phone keeps its own theme, language, density and shortcuts.

### 2.3 `profile`

Exactly one row.

| Column                     | Type    | Null | Default       | Notes                                                                                                                                                                                                           |
| -------------------------- | ------- | ---- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                       | TEXT    | no   | `'usr_local'` | PK; constant                                                                                                                                                                                                    |
| `name`                     | TEXT    | no   | —             | 1–80 chars                                                                                                                                                                                                      |
| `email`                    | TEXT    | yes  | NULL          | ≤ 254 chars, `local@domain` shape                                                                                                                                                                               |
| `avatar_blob`              | TEXT    | yes  | NULL          | `blb_` id of `blobs` (`blb_<sha256>`), kept alive by an `avatar` blob ref (L02 §2.2), not a declared FK; PNG, square, ≤ 512 px, ≤ 1 MB; written from M4, when `profile.setAvatar` lands with uploads (L14; R98) |
| `created_at`, `updated_at` | INTEGER | no   | —             |                                                                                                                                                                                                                 |

`User.initials` is derived: first letter of the first and last words of `name`, upper-cased by the
locale; one word → its first two letters; empty → `?`.

### 2.4 Boot cache (renderer)

`localStorage['koda.boot'] = { theme, locale, density, fontSize, reduceMotion, translucentFrame,
v: 1 }`, written by the renderer whenever those values change, read before the Core answers so the
first paint has the right theme, frame and language. The Core is the source of truth; on mismatch the
Core value wins.

## 3. Contract

M4 adds local-only `app.pickGrants({ kind: 'file' | 'directory', multiple? }) → { grants }`.
The native dialog issues one-time path grants for the active client (L03 §5.8). Cancellation
returns an empty array. Multi-select applies to files. Folder preferences still use
`app.chooseFolder`. No renderer sends an absolute picker path to redeem a grant.
The active desktop connection must be the same after the dialog closes. Check each selected
path against the requested kind and current file policy before issuing any grant. Return at
most 200 tokens. The headless Core returns `core.no_host` (R357).

| Name                           | Shape   | Input → Output                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Principal                                                                                                                                                                                                                                                                                                                                  | Errors                                                                                                              |
| ------------------------------ | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `settings.all`                 | query   | `{}` → `{ workspace: Record<key, value>, device: Record<key, value>, registryVersion }` (device = the caller's)                                                                                                                                                                                                                                                                                                                                                   | remote-allowed                                                                                                                                                                                                                                                                                                                             | —                                                                                                                   |
| `settings.set`                 | command | `{ key, value, idempotencyKey? }` → `{ key, value }`                                                                                                                                                                                                                                                                                                                                                                                                              | remote-allowed, with `accessFor` by key (L01 §3.2): policy `L` keys are local-only (a device gets `rpc.forbidden`, `local_only`); policy `S` keys → `settings.forbidden` from any principal. Device scope: static `read`, with `scopeFor` = `manage` for workspace keys and unknown keys (a device writes its own device keys with `read`) | `settings.unknown_key`, `settings.invalid_value`, `settings.forbidden`, `settings.precondition`, `vault.locked`     |
| `settings.reset`               | command | `{ keys?: string[] }` (absent = every key of the caller's device scope) → `{ reset: string[] }`; each key is handled exactly as `settings.set(key, <registry default>)`: the same policy (`S` keys → `settings.forbidden`), the same access per key, and for `guardrails.*` the same covered write (a widening while the vault is not `unlocked` → `vault.locked`; a narrowing through the overlay). Atomic: one refused key refuses the call and nothing changes | remote-allowed, with `accessFor` and `scopeFor` by key as `settings.set` (workspace policy-`L` keys local-only; `manage` when any named key is a workspace or unknown key; the caller's device keys with `read`)                                                                                                                           | `settings.unknown_key`, `settings.forbidden`, `vault.locked`, `rpc.forbidden` (`local_only`)                        |
| `settings.shortcuts`           | query   | `{}` → `Shortcut[]` (catalog merged with the caller's overrides; `keys` is the override, `[]` = unassigned, or `null` = the platform default in `defaultKeys`; `problem?: 'taken'` §5.4)                                                                                                                                                                                                                                                                          | remote-allowed                                                                                                                                                                                                                                                                                                                             | —                                                                                                                   |
| `settings.setShortcut`         | command | `{ id, keys: string[] \| null, replace?: boolean }` (`null` = default, `[]` = unassigned) → `{ shortcut, conflicts: ID[] }`                                                                                                                                                                                                                                                                                                                                       | remote-allowed (own device; device scope `read`)                                                                                                                                                                                                                                                                                           | `shortcut.reserved`, `shortcut.invalid` (also an unknown shortcut id), `shortcut.conflict` (unless `replace: true`) |
| `profile.get`                  | query   | `{}` → `User & { avatarUrl?: string }` (replaces `session.user()`)                                                                                                                                                                                                                                                                                                                                                                                                | remote-allowed                                                                                                                                                                                                                                                                                                                             | —                                                                                                                   |
| `profile.update`               | command | `{ name?, email? }` → `User`                                                                                                                                                                                                                                                                                                                                                                                                                                      | local-only                                                                                                                                                                                                                                                                                                                                 | `profile.invalid_name`, `profile.invalid_email`                                                                     |
| `profile.setAvatar`            | command | `{ uploadId }` (L14) → `User`                                                                                                                                                                                                                                                                                                                                                                                                                                     | local-only                                                                                                                                                                                                                                                                                                                                 | `profile.avatar_invalid`                                                                                            |
| `profile.clearAvatar`          | command | `{}` → `User`                                                                                                                                                                                                                                                                                                                                                                                                                                                     | local-only                                                                                                                                                                                                                                                                                                                                 | —                                                                                                                   |
| `onboarding.status`            | query   | `{}` → `{ firstRun: boolean, completedAt?, skipped?: boolean }`                                                                                                                                                                                                                                                                                                                                                                                                   | remote-allowed (`read`; topic `settings`; `system.boot` returns it on every target, L01 §3.3)                                                                                                                                                                                                                                              | —                                                                                                                   |
| `onboarding.complete`          | command | `{ skipped: boolean, idempotencyKey }` → `{ landing: { kind: 'conversation', id } \| { kind: 'route', path } }`                                                                                                                                                                                                                                                                                                                                                   | local-only                                                                                                                                                                                                                                                                                                                                 | —                                                                                                                   |
| `app.about`                    | query   | `{}` → `{ version, commit, buildDate, channel, signingTrack, updateMode, electron, chromium, node, os, arch, contractVersion, schemaVersion, dataDir, logsDir, crashDir }` (L29 build manifest)                                                                                                                                                                                                                                                                   | remote-allowed (only `version`, `contractVersion` to devices)                                                                                                                                                                                                                                                                              | —                                                                                                                   |
| `app.storageStats`             | query   | `{}` → `{ dataDir, totalBytes, dbBytes, blobBytes, browserProfilesBytes }` (computed by L02)                                                                                                                                                                                                                                                                                                                                                                      | local-only                                                                                                                                                                                                                                                                                                                                 | —                                                                                                                   |
| `app.revealPath`               | command | `{ which: 'data' \| 'logs' \| 'crashes' \| 'workspace' \| 'notices' }` → `{ ok }` (main opens the OS file manager, or for `notices` the text itself)                                                                                                                                                                                                                                                                                                              | local-only                                                                                                                                                                                                                                                                                                                                 | —                                                                                                                   |
| `system.permissions.list`      | query   | `{}` → `{ items: { kind, state }[] }`: what the system of this computer has to allow (§5.14). Local only                                                                                                                                                                                                                                                                                                                                                          |
| `system.permissions.request`   | command | `{ kind, still? }` → `{ outcome }`: leads the person to one of them (§5.14). Local only                                                                                                                                                                                                                                                                                                                                                                           |
| `app.chooseFolder`             | command | `{ purpose: 'workspace' \| 'worktrees' \| 'projects' }` (the export destination is not chosen here, §5.6) → `{ path } \| { cancelled: true }` (main shows the OS dialog)                                                                                                                                                                                                                                                                                          | local-only                                                                                                                                                                                                                                                                                                                                 | —                                                                                                                   |
| `settings.importLegacy`        | command | `{ preferences?: unknown, settings?: unknown }` → `{ applied: { key, value }[], skipped: { key, reason: 'default' \| 'invalid' \| 'review' \| 'unknown' }[], alreadyImported: boolean }` (mapping and rules in L30 §5.10.1; idempotent through `kernel_meta` `settings.legacyImportedAt`)                                                                                                                                                                         | local-only                                                                                                                                                                                                                                                                                                                                 | —                                                                                                                   |
| `settings.legacyReview`        | query   | `{}` → `{ key, value }[]` the import left as `review` (the one-time card)                                                                                                                                                                                                                                                                                                                                                                                         | local-only                                                                                                                                                                                                                                                                                                                                 | —                                                                                                                   |
| `settings.dismissLegacyReview` | command | `{ keys?: string[] }` → `{ ok }`                                                                                                                                                                                                                                                                                                                                                                                                                                  | local-only                                                                                                                                                                                                                                                                                                                                 | —                                                                                                                   |

For `app.revealPath` the desktop can also send `{ which: 'agentOutput', agentId }` (R375).
Resolve the effective signed folder of a live agent on the Core. Refuse a missing agent
or an unavailable covered path. Reject caller-supplied paths and other extra fields.

Domain events: `settings.changed { key, scope, principal }` (change-feed topic `settings`),
`profile.changed` (topic `profile`), `onboarding.completed { skipped }`. Main subscribes to
`settings` and applies the keys whose _Effect_ says "main".

## 4. State machines

### 4.1 First run

| State \ Event | Core boot, DB new | Core boot, `onboarding.completedAt` set | step change                        | `complete(skipped:false)` | `complete(skipped:true)` | app quits mid-flow                                              |
| ------------- | ----------------- | --------------------------------------- | ---------------------------------- | ------------------------- | ------------------------ | --------------------------------------------------------------- |
| `fresh`       | `onboarding`      | —                                       | —                                  | —                         | —                        | —                                                               |
| `onboarding`  | —                 | —                                       | `onboarding` (renderer-only state) | `done`                    | `done`                   | `onboarding` (restarts at step 1; anything already saved stays) |
| `done`        | —                 | `done`                                  | —                                  | idempotent → same landing | idempotent               | —                                                               |

`firstRun` is true while `onboarding.completedAt` is unset. A database restored from backup
carries its own value. Onboarding is never shown again automatically after `done`.

Vault branch inside step 2 (renderer-only, §5.9): before showing any key field the step reads L03
`vault.status`. `unlocked` → key fields (with a secure OS backend L03 §4.1 creates and wraps the
key at boot, so this is the normal case). `uninitialized` with an OS keyring → `vault.setup({ method:
'safe-storage' })`, which is a no-op when the key already exists (round 8, L03 §4.1), then key
fields. `unavailable` (no OS keyring, or a backend L03 refuses) → the L03 passphrase setup card
("Koda can't use your system keychain; choose a passphrase") must be completed first; "I'll do this
later" skips the step with nothing stored, and the card then says that permissions (trusting a
folder, "Always allow", raising a mode) cannot be granted until a passphrase is chosen (message key
`onboarding.vault_later_permissions`); those commands fail `vault.unavailable`, whose screen is
this card.

### 4.2 Setting write (renderer pattern, L30)

`idle → pending (optimistic value shown) → saved (tick shown 1.5 s) → idle`;
`pending → error (value rolled back, toast with message key) → idle`. A value that was refused never
shows the tick (R4747).

The rows of `agents` and `safety` skip the optimistic value: they decide what agents may do, so the
stored value stays on screen until the Core answers, and a refused one stays in its field (R4550).

## 5. Rules and limits

### 5.1 Registry of every setting

Each key is declared once in `src/contracts/settings.ts` with scope, Zod schema, default, policy,
owner and effect. Scope `W` = workspace (`settings`), `D` = device (`device_settings`). Policy `L`
= local-only, `R` = remote-allowed (scope `manage` for `W`, any device for its own `D`), `S` =
written only by the named command, never by `settings.set` (`settings.forbidden`). A key is named
`<area>.<name>`; the flat names of the existing `Preferences` keys are kept. In the contract the
policy `R` device-scope rule is the metadata `scopeFor` (L01 §3.2): `settings.set` and
`settings.reset` have static scope `read` and ask for `manage` when the key is a workspace key or
unknown (fail closed). Other documents refer
to a key as "setting `<key>`" and do not restate its default (the docs check in §10 #17 enforces
the names).

**Presentation and general (existing `Preferences`, `AppPreferences` and `settings-store` rows)**

| Key                                                              | UI row                                           | Scope            | Type / default / range                                                                                                    | Policy | Effect                                                                                                                                                                                                       |
| ---------------------------------------------------------------- | ------------------------------------------------ | ---------------- | ------------------------------------------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `theme`                                                          | Appearance → Theme; user menu                    | D                | `dark \| light \| system`, default `system` (the mock's `dark` ignores the OS choice)                                     | R      | renderer applies class; `system` follows `prefers-color-scheme` live; main sets `nativeTheme.themeSource` for the local desktop                                                                              |
| `translucentFrame`                                               | Appearance → Translucent frame                   | D                | bool, `true`                                                                                                              | R      | renderer and main: the frame lets through what is behind the window where the system has a material for it; the row is shown only there (ADR 0211)                                                           |
| `density`                                                        | Appearance → Density                             | D                | `comfortable \| compact`, `comfortable`                                                                                   | R      | renderer                                                                                                                                                                                                     |
| `locale`                                                         | Language → Language; user menu                   | D                | `en \| pt-BR`; first-run default from `app.getPreferredSystemLanguages()[0]` (`pt*` → `pt-BR`, else `en`)                 | R      | renderer i18n immediately; for `local-desktop` main rebuilds menus, tray and OS-notification texts; a device's value drives its own push texts (L24)                                                         |
| `agentLocale`                                                    | Language → Agents reply in                       | W                | `en \| pt-BR`; first-run default = the desktop's first-run `locale`                                                       | R      | language of agents' system prompts (L00 §4.5, L07 `{locale}`) and of starter seeds (L10); new turns only, running turns unchanged                                                                            |
| `reduceMotion`                                                   | Appearance → Reduce motion                       | D                | bool; first-run default = OS reduced-motion setting                                                                       | R      | renderer                                                                                                                                                                                                     |
| `animateMascots`                                                 | Appearance → Animate agents                      | D                | bool, `true`                                                                                                              | R      | renderer; forced off while `reduceMotion`                                                                                                                                                                    |
| `usageDisplay`                                                   | Appearance → Usage shown as                      | D                | `used \| remaining`, `used`                                                                                               | R      | status bar, Models page (L22)                                                                                                                                                                                |
| `statusBarDetail`                                                | Appearance → Status bar detail                   | D                | `compact \| detailed`, `detailed`                                                                                         | R      | status bar (L22)                                                                                                                                                                                             |
| `fontSize`                                                       | Appearance → Interface font size                 | D                | int 12–15, 13                                                                                                             | R      | renderer (`fontScaleVars`)                                                                                                                                                                                   |
| `chatWidth`                                                      | Appearance → Chat width                          | D                | `narrow \| comfortable \| wide`, `comfortable`                                                                            | R      | renderer                                                                                                                                                                                                     |
| `activityDetail`                                                 | Appearance → Agent activity                      | D                | `compact \| normal \| verbose`, `normal` (04-chat "Work rows")                                                            | R      | renderer                                                                                                                                                                                                     |
| `sendWith`                                                       | General → Send messages with                     | D                | `enter \| mod-enter`, `enter`                                                                                             | R      | composer; the shortcut catalog's `send`/`newline` follow it                                                                                                                                                  |
| `landingPage`                                                    | General → Default landing page                   | D                | `last \| inbox \| chat \| tasks \| agents`, `last`                                                                        | R      | renderer; `last` restores `nav.lastRoute`                                                                                                                                                                    |
| `nav.lastRoute`                                                  | —                                                | D                | string route, none                                                                                                        | R      | written by the renderer on navigation, debounced 1 s                                                                                                                                                         |
| `launchAtLogin`                                                  | General → Launch at login                        | W (this machine) | bool, **`false`**                                                                                                         | L      | main: §5.7. Default changed from the mock's `true`: macOS reports every new login item to the user, so Koda adds one only when asked                                                                         |
| `confirmClose`                                                   | General → Confirm before closing                 | W                | bool, `true`                                                                                                              | L      | main quit gate when runs are active (L01 §5.5)                                                                                                                                                               |
| `keepAwake`                                                      | General → Keep the computer awake                | W                | bool, `true`                                                                                                              | L      | Core: `Activity.keepAwake`, held by main (L01 §5.6)                                                                                                                                                          |
| `permissionMode`                                                 | General → Default permission mode                | W                | `ask \| auto-edit \| plan \| full-access`, `ask`                                                                          | L      | default mode of agents created afterwards (L10); existing agents unchanged, unless the person gives it to them with the button under it (`agents.update` for each, R5847); unattended caps still apply (L09) |
| `workspaceFolder`                                                | General → Workspace folder                       | W                | absolute path, default `~/Koda`                                                                                           | L      | root of agents' output folders and exports (L10, L14); §5.8                                                                                                                                                  |
| `workspace.leadAgentId`                                          | General → Workspace lead                         | W                | `agt_` id or `null`, `null` (= resolved by L10: the starter `lead` if present, else the first agent)                      | R      | "Let the lead decide" routing and "Ask the lead instead" (L10 workspace lead, L17); L10 keeps it valid when the agent is archived or deleted                                                                 |
| `dateFormat`                                                     | Language → Date format                           | D                | `auto \| dmy \| mdy \| ymd`, `auto`                                                                                       | R      | renderer formatters; `auto` = locale's                                                                                                                                                                       |
| `timeFormat`                                                     | Language → Time format                           | D                | `12h \| 24h`; default from the locale (`en` → `12h`, `pt-BR` → `24h`)                                                     | R      | renderer formatters                                                                                                                                                                                          |
| `timezone`                                                       | Language → Timezone                              | W                | `auto` or IANA name validated against `Intl.supportedValuesOf('timeZone')`, `auto`                                        | R      | Core resolves `auto` from the OS at boot and every 10 min; default tz for new schedules (L18); day boundaries of "Today" (L22), usage buckets and reports (L21); DND window (L25)                            |
| `notifications.needsYou` / `.finished` / `.failed` / `.mentions` | Notifications → events                           | W                | bool, all `true`                                                                                                          | R      | L25 OS notifications; inbox items are always created                                                                                                                                                         |
| `notifications.sounds`                                           | Notifications → Sounds                           | W                | bool, `false`                                                                                                             | R      | L25                                                                                                                                                                                                          |
| `notifications.doNotDisturb`                                     | Notifications → Do not disturb                   | W                | `{ enabled: bool, from: 'HH:00', to: 'HH:00' }`, `{ false, '22:00', '08:00' }`; may cross midnight; `from = to` = all day | R      | L25 §5.8 suppresses OS notifications and sounds; L24 suppresses pushes; inbox and badge continue; evaluated in `timezone`                                                                                    |
| `notifications.badge`                                            | Notifications → Badge the app icon               | W                | bool, `true`                                                                                                              | R      | L25 §5.12; main sets the badge                                                                                                                                                                               |
| `notifications.escalateAfterMinutes`                             | Notifications → Escalate to paired devices after | W                | int 0–60 or `null` (never), `3`; `0` = as soon as the user is not active                                                  | R      | L25 §5.11 escalation to devices (L24 delivers)                                                                                                                                                               |
| `notifications.idleSeconds`                                      | same group                                       | W                | int 15–600, `60`                                                                                                          | R      | the "user is active" threshold of L25 §5.10, used for suppression and escalation                                                                                                                             |
| `shortcuts.overrides`                                            | Shortcuts                                        | D                | `Record<id, string[]>`, `{}`                                                                                              | R      | §5.4                                                                                                                                                                                                         |
| `git.branchPrefix`                                               | Git → Default branch prefix                      | W                | `^[A-Za-z0-9._/-]{0,32}$`, `koda/`                                                                                        | R      | L20, L17                                                                                                                                                                                                     |
| `git.autoFetch`                                                  | Git → Auto-fetch interval                        | W                | `off \| 5m \| 15m \| 60m`, `15m`                                                                                          | R      | L20                                                                                                                                                                                                          |
| `git.worktreePath`                                               | Git → Create worktrees in                        | W                | absolute path, `~/Koda/worktrees`                                                                                         | L      | L20 (new worktrees only)                                                                                                                                                                                     |
| `git.projectsFolder`                                             | Git → Clone projects into                        | W                | absolute path, `~/Koda/projects`                                                                                          | L      | L20 clone destination                                                                                                                                                                                        |
| `git.autoCleanupWorktrees`                                       | Git → Clean up merged worktrees                  | W                | `off \| 1d \| 7d \| 30d`, `off`                                                                                           | L      | L20                                                                                                                                                                                                          |
| `git.coAuthor`                                                   | Git → Co-author agent commits                    | W                | bool, `true`                                                                                                              | R      | L20                                                                                                                                                                                                          |
| `git.draftPrs`                                                   | Git → Open pull requests as draft                | W                | bool, `true`                                                                                                              | R      | L20                                                                                                                                                                                                          |
| `terminal.scrollback`                                            | Git → Terminal scrollback lines                  | W                | int 1,000–100,000, `10000`                                                                                                | R      | L20 headless terminal buffers (new terminals)                                                                                                                                                                |
| `updates.auto`                                                   | About → Install updates automatically            | W                | bool, `true`                                                                                                              | L      | L29: download in background, install on quit; row hidden when `updateMode = notify`                                                                                                                          |
| `updates.channel`                                                | About → Update channel                           | W                | `stable \| beta`, `stable`                                                                                                | L      | L29                                                                                                                                                                                                          |
| `backup.auto`                                                    | Privacy → Automatic backups                      | W                | bool, `true`                                                                                                              | L      | L02 daily backup                                                                                                                                                                                             |
| `backup.keep`                                                    | same group                                       | W                | int 1–30, `7`                                                                                                             | L      | L02 retention                                                                                                                                                                                                |
| `storage.workspaceLimitBytes`                                    | Privacy → Workspace storage limit                | W                | int 1 GiB–10 TiB or `null` (unlimited), `null`                                                                            | L      | L02 §5.12, L14                                                                                                                                                                                               |
| `onboarding.completedAt`, `onboarding.skipped`                   | —                                                | W                | ms / bool                                                                                                                 | S      | written by `onboarding.complete` (§4.1)                                                                                                                                                                      |

**Engine, work and safety keys named by other documents**

| Key                                                                                                                                                                      | UI row                                              | Scope | Type / default / range                                                                   | Policy                          | Effect                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------- | ----- | ---------------------------------------------------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `providers.maxRetries`                                                                                                                                                   | Providers → Retries on transient errors             | W     | int 0–8, `4`                                                                             | R                               | L04 retry policy                                                                                                               |
| `providers.testTimeoutSeconds`                                                                                                                                           | Providers → Connection test timeout                 | W     | int 5–60, `20`                                                                           | R                               | L04 §5.5 connection test (`providers.test`)                                                                                    |
| `catalogue.refreshHours`                                                                                                                                                 | Providers → Model catalogue refresh                 | W     | int 6–168, `24`                                                                          | R                               | L04 background refresh                                                                                                         |
| `catalogue.networkRefresh`                                                                                                                                               | Privacy → Refresh the model catalogue online        | W     | bool, `true`                                                                             | L                               | L04; off = bundled snapshot only                                                                                               |
| `runtimes.claudeCli` / `.codex` / `.copilot` / `.antigravity` / `.grokBuild` / `.mistralVibe` / `.kimiCode` / `.qwenCode` / `.minimaxCode` / `.openCode` / `.acpGeneric` | Labs → one switch each                              | W     | bool, all `false`                                                                        | S (`runtimes.setFlag`, L05)     | L05 §5.10; turning on requires the current disclosure                                                                          |
| `labs.mcpApps`                                                                                                                                                           | Labs → MCP Apps                                     | W     | bool, `false`                                                                            | L                               | L15 §5.13: MCP App frames (R32)                                                                                                |
| `runtimes.maxProcesses`                                                                                                                                                  | Labs → CLI runtimes                                 | W     | int 1–32, `8`                                                                            | L                               | L05 §5.12: live CLI processes at once                                                                                          |
| `runtimes.idleProcessMinutes`                                                                                                                                            | same group                                          | W     | int 1–60, `10`                                                                           | L                               | L05 §5.12: idle CLI process exits after                                                                                        |
| `runtimes.turnCapMinutes`                                                                                                                                                | same group                                          | W     | int 1–240, `30`                                                                          | L                               | L05 §5.12: longest single CLI turn                                                                                             |
| `mcp.runtime.preferManaged`                                                                                                                                              | Integrations → MCP → Runtimes                       | W     | bool, `false`                                                                            | L                               | L15 §5.17: use the managed Node/uv even when a system one is present                                                           |
| `runs.globalLimit`                                                                                                                                                       | Agents → Runs at the same time                      | W     | int 1–32, `6`                                                                            | R                               | L06 queue (`task-limit` hold)                                                                                                  |
| `runs.autoResume`                                                                                                                                                        | Agents → Resume interrupted runs                    | W     | `off \| safe`, `safe`                                                                    | L                               | L06 recovery                                                                                                                   |
| `tools.deferThresholdTokens`                                                                                                                                             | Agents → Tools                                      | W     | int 0–50,000, `15000`                                                                    | R                               | L08 §5.8: above this, deferrable tools are listed for search instead of loaded                                                 |
| `tools.trashRetentionDays`                                                                                                                                               | Agents → Tools                                      | W     | int 1–30, `7`                                                                            | L                               | L08 §5.7: how long deleted files stay in trash for undo                                                                        |
| `memory.consolidation`                                                                                                                                                   | Memory → Consolidate memories                       | W     | bool, `true`                                                                             | R                               | L11                                                                                                                            |
| `memory.embeddingDownloadAccepted`                                                                                                                                       | Memory → Local search model                         | W     | bool, `false`                                                                            | L                               | L11: the local embedding model is downloaded only after this is `true`; text-only until then                                   |
| `voice.dictationWith`                                                                                                                                                    | Providers → Voice → Dictation with                  | W     | `auto \| local \|` a model id, `auto`                                                    | L                               | L14 §5.5.1: `auto` is this computer once its speech model is there, else a connected model; `local` never leaves this computer |
| `voice.dictationLanguage`                                                                                                                                                | Providers → Voice → Language                        | W     | `auto` or one of 28 ISO 639-1 codes, `auto`                                              | R                               | L14 §5.5.1                                                                                                                     |
| `automations.maxRunsPerHour`                                                                                                                                             | Automations → Runs per hour (all)                   | W     | int 10–300, `100`                                                                        | R                               | L18                                                                                                                            |
| `automations.autoPauseAfter`                                                                                                                                             | Automations → Pause after consecutive failures      | W     | int 2–20, `5`                                                                            | R                               | L18                                                                                                                            |
| `automations.webhookBaseUrl`                                                                                                                                             | Automations → Webhook address                       | W     | `https://host[:port]` or `null`, `null`                                                  | L                               | L18 §5.5: public base of webhook URLs; the webhook listener is not the L24 server                                              |
| `automations.webhookPort`                                                                                                                                                | same group                                          | W     | int 1024–65535, `47823`                                                                  | L                               | L18 §5.5 listener port, opened only while a webhook automation exists                                                          |
| `automations.eventPollSeconds`                                                                                                                                           | Automations → Check integrations every              | W     | int 30–900, `60`                                                                         | R                               | L18 §5.7.2: poll interval of event intakes (Jira never below 120)                                                              |
| `automations.reconcileMinutes`                                                                                                                                           | same group                                          | W     | int 5–60, `15`                                                                           | R                               | L18 §5.7.2: reconcile pass while a webhook is verified                                                                         |
| `automations.relayWebhooks`                                                                                                                                              | Automations → Receive webhooks through the relay    | W     | bool, `false`                                                                            | L                               | L18 §5.7.2, L24 §5.5: relay ingress; turning it on shows `automations.relay_webhooks_risk`                                     |
| `automations.wakeToRun`                                                                                                                                                  | Automations → Wake this computer to run             | W     | bool, `false`                                                                            | L                               | L18 §5.4: main arms one OS wake timer (L01 `power.scheduleWake`)                                                               |
| `channels.everyoneListens`                                                                                                                                               | Agents → Runs group                                 | W     | bool, `true`                                                                             | R                               | L19 §5.1.1                                                                                                                     |
| `channels.assignmentsPerRequest`                                                                                                                                         | Agents → Channels group                             | W     | int 1–20, `8`                                                                            | R                               | L19                                                                                                                            |
| `channels.activePerConversation`                                                                                                                                         | same group                                          | W     | int 1–8, `2`                                                                             | R                               | L19 (`channel-limit` hold)                                                                                                     |
| `channels.maxDepth`                                                                                                                                                      | same group                                          | W     | int 1–3, `2`                                                                             | R                               | L19                                                                                                                            |
| `channels.delegatesPerRun`                                                                                                                                               | same group                                          | W     | int 1–20, `8`                                                                            | R                               | L19                                                                                                                            |
| `usage.retentionDays`                                                                                                                                                    | Privacy → Keep detailed usage for                   | W     | int 90–3,650, `400`                                                                      | L                               | L21 raw ledger pruning                                                                                                         |
| `guardrails.limits.unattendedWallMinutes`                                                                                                                                | Permissions & safety → Limits                       | W     | int 1–240, `30`                                                                          | S (`guardrails.setLimits`, L09) | L09 §5.12, §5.14                                                                                                               |
| `guardrails.limits.identicalCalls`                                                                                                                                       | same group                                          | W     | int 2–10, `3`                                                                            | S (`guardrails.setLimits`)      | L09 §5.12                                                                                                                      |
| `guardrails.limits.repeatedCallResults`                                                                                                                                  | same group                                          | W     | int 1–10, `3`                                                                            | S (`guardrails.setLimits`)      | L09 §5.12                                                                                                                      |
| `guardrails.limits.consecutiveFailures`                                                                                                                                  | same group                                          | W     | int 3–50, `10`                                                                           | S (`guardrails.setLimits`)      | L09 §5.12                                                                                                                      |
| `guardrails.approvalExpiry.attendedMinutes`                                                                                                                              | Permissions & safety → Approvals expire after       | W     | int 60–10,080, `1440`                                                                    | S (`guardrails.setLimits`)      | L09 §5.8                                                                                                                       |
| `guardrails.approvalExpiry.unattendedMinutes`                                                                                                                            | same group                                          | W     | int 5–240, `30`                                                                          | S (`guardrails.setLimits`)      | L09 §5.8                                                                                                                       |
| `guardrails.approvalExpiry.remoteCallMinutes`                                                                                                                            | same group                                          | W     | int 1–60, `10`                                                                           | S (`guardrails.setLimits`)      | L09 §5.8: a parked remote call (L24 §5.9) fails when it expires                                                                |
| `guardrails.denylistExtra`                                                                                                                                               | Permissions & safety → Extra protected paths        | W     | array of ≤ 200 glob strings, `[]`                                                        | L                               | added to the L03 path denylist                                                                                                 |
| `guardrails.sandboxReadExtra`                                                                                                                                            | Permissions & safety → Extra sandbox read paths     | W     | array of ≤ 100 absolute paths, `[]`                                                      | L                               | L09 §5.10: read paths added to the shell sandbox; the denylist still applies                                                   |
| `guardrails.tasks.maxChainDepth`                                                                                                                                         | Permissions & safety → Limits                       | W     | int 1–3, `2`                                                                             | L                               | L09 §5.6.3: depth of tasks started by other tasks' runs                                                                        |
| `guardrails.tasks.maxSystemStartsPerRootRun`                                                                                                                             | same group                                          | W     | int 0–20, `5`                                                                            | L                               | L09 §5.6.3                                                                                                                     |
| `guardrails.auditRetentionDays`                                                                                                                                          | Permissions & safety → Keep decision log for        | W     | int 7–3,650, `90`                                                                        | L                               | L09 §5.17                                                                                                                      |
| `computer.browser.enabled`                                                                                                                                               | Computer use                                        | W     | bool, `true`                                                                             | L                               | L23                                                                                                                            |
| `computer.browser.headless`                                                                                                                                              | same group                                          | W     | bool, `false`                                                                            | L                               | L23                                                                                                                            |
| `computer.browser.engine`                                                                                                                                                | same group                                          | W     | `playwright-chromium \| chrome \| msedge`, `playwright-chromium`                         | L                               | L23 §5.1                                                                                                                       |
| `computer.desktop.enabled`                                                                                                                                               | same group                                          | W     | bool, `false`                                                                            | L                               | L23; main registers the stop hotkey while on                                                                                   |
| `computer.frames.retentionDays`                                                                                                                                          | same group                                          | W     | int 1–365 or `0` (keep while the conversation exists), `30`                              | L                               | L23 §5.10                                                                                                                      |
| `computer.browser.contextIdleMinutes`                                                                                                                                    | same group                                          | W     | int 1–60, `10`                                                                           | L                               | L23 §5.1: an idle browser context closes after this                                                                            |
| `computer.browser.maxSessionMinutes`                                                                                                                                     | same group                                          | W     | int 1–240, `60`                                                                          | L                               | L23 §5.7: wall-time limit of a browser session                                                                                 |
| `computer.browser.takeOverMinutes`                                                                                                                                       | same group                                          | W     | int 5–240, `30`                                                                          | L                               | L23 §5.8: an unanswered take-over expires and holds the run `approval-expired`                                                 |
| `computer.desktop.maxSessionMinutes`                                                                                                                                     | same group                                          | W     | int 1–120, `30`                                                                          | L                               | L23 §5.7: wall-time limit of a desktop session                                                                                 |
| `computer.desktop.maxActions`                                                                                                                                            | same group                                          | W     | int 10–2,000, `300`                                                                      | L                               | L23 §5.7: action limit of a desktop session                                                                                    |
| `computer.desktop.typeDelayMs`                                                                                                                                           | same group                                          | W     | int 0–50, `8`                                                                            | L                               | L23 §5.4: delay between typed characters                                                                                       |
| `computer.desktop.uinputOptIn`                                                                                                                                           | same group                                          | W     | bool, `false`                                                                            | L                               | L23 §5.4: Wayland without the RemoteDesktop portal injects through `/dev/uinput`; turning it on shows the risk text            |
| `hosts.maxOfflineHours`                                                                                                                                                  | Hosts → Pause host runs after this computer is away | W     | int 1–168, `24`                                                                          | L                               | L24b §5.26: a remote-core host pauses its runs after this long without a linked desktop; sent in `hostlink.hello`              |
| `hosts.coreIdleExitHours`                                                                                                                                                | Hosts → Stop Koda on hosts when idle after          | W     | int 1–168, `24`                                                                          | L                               | L24b §5.13: the host Core exits after this long with no link and no running run                                                |
| `hosts.sessionRetentionDays`                                                                                                                                             | Hosts → Keep closed host sessions for               | W     | int 1–30, `7`                                                                            | L                               | L24b §5.23: the host deletes a closed session's rows this long after the desktop acknowledged it                               |
| `hosts.watchPollSeconds`                                                                                                                                                 | Hosts → File change polling                         | W     | int 2–60, `5`                                                                            | R                               | L24b §5.5: stat-walk interval of `watch` on agentless hosts                                                                    |
| `remote.enabled`                                                                                                                                                         | Remote → Allow remote access                        | W     | bool, `false`                                                                            | L                               | L24                                                                                                                            |
| `remote.reach`                                                                                                                                                           | Remote → Reach this Koda via                        | W     | `local \| tailscale \| tunnel \| lan \| relay`, `local`                                  | L                               | L24 §5.1 (listener, origin and TLS per mode)                                                                                   |
| `remote.port`                                                                                                                                                            | same group                                          | W     | int 1024–65535, `7319`                                                                   | L                               | L24                                                                                                                            |
| `remote.publicOrigin`                                                                                                                                                    | same group                                          | W     | `https://host[:port]` or `null`, `null`; required for `tunnel`                           | L                               | L24 §5.1 (device origin in `tunnel` mode)                                                                                      |
| `remote.tunnelClientHeader`                                                                                                                                              | same group                                          | W     | HTTP header name or `null`, `null`                                                       | L                               | L24 §5.7: client address header trusted from a loopback tunnel client                                                          |
| `remote.relay.url`                                                                                                                                                       | Remote → Relay                                      | W     | `https://` base URL or `null`, `null`; required for `relay`                              | L                               | L24 §5.8 (`packages/relay`, R32)                                                                                               |
| `remote.keepAwake`                                                                                                                                                       | Remote → Keep this computer awake                   | W     | bool, `false`                                                                            | L                               | L24: main holds a power-save blocker while remote access is on                                                                 |
| `remote.deviceLifetimeDays`                                                                                                                                              | Remote → Devices                                    | W     | int 1–365 or null (never), `null`                                                        | L                               | L24 §5.4: default lifetime offered when pairing                                                                                |
| `diagnostics.crashUpload.enabled`                                                                                                                                        | Privacy → Send crash reports                        | W     | bool, `false`                                                                            | L                               | L29 §5.9.2: opt-in crash upload (R65); off deletes the outbox                                                                  |
| `diagnostics.crashUpload.endpoint`                                                                                                                                       | same group                                          | W     | `https://` Sentry DSN (loopback `http:` allowed) or `''` = the build's default DSN, `''` | L                               | L29 §5.9.2: where envelopes go                                                                                                 |

**Stored elsewhere (listed so the settings index maps every row)**

| UI row                                                | Stored by                                                                                                                            |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Git → Profiles                                        | L20 `git_profiles`                                                                                                                   |
| Providers, Integrations summary rows                  | read-only views of L04, L16                                                                                                          |
| Memory → Embedding model                              | L11 embedding spaces (`memory.setEmbeddingModel`)                                                                                    |
| Permissions & safety → Run commands without a sandbox | L09 `unsandboxed_targets`, one row per target: this machine and each host (`guardrails.setAllowUnsandboxed { value, hostId? }`, R72) |
| Permissions & safety → Budgets, rules, egress hosts   | L09 tables (`guardrails.*` commands)                                                                                                 |
| Labs → disclosures                                    | L05 `runtime_disclosures`                                                                                                            |
| Privacy & data → vault rows, image hosts, audit log   | L03                                                                                                                                  |
| Remote → Devices                                      | L24 `devices`                                                                                                                        |
| Hosts                                                 | L24b `hosts`                                                                                                                         |
| Agents → Archived agents                              | L10 `agents`                                                                                                                         |

**Removed keys**

| Key                                                                      | Reason                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `storeLocally`                                                           | every conversation is always stored locally; the row becomes **Data folder**: real path, size from `app.storageStats`, "Reveal"                                                                                                             |
| `telemetry`                                                              | no usage data is collected at all; crash reports have their own explicit opt-in `diagnostics.crashUpload.enabled` (R65, §5.6), so a legacy `telemetry: true` is never carried over (`settings.importLegacy` skips it with reason `unknown`) |
| `doNotDisturb`, `dndFrom`, `dndTo`, `badge`                              | replaced by `notifications.doNotDisturb` and `notifications.badge` (one shape with L25)                                                                                                                                                     |
| `remote.escalateAfterMinutes`, `remote.idleSeconds`                      | replaced by `notifications.escalateAfterMinutes` and `notifications.idleSeconds` (one definition of "active")                                                                                                                               |
| `computer.stopHotkey`                                                    | the stop hotkey is the shortcut `stop-computer-use` (§5.4)                                                                                                                                                                                  |
| `profile.timeZone` (L21)                                                 | the workspace time zone is `timezone`                                                                                                                                                                                                       |
| `remote.bind`, `remote.tls`, `remote.relay.enabled`                      | replaced by `remote.reach` (one mode decides listener, origin and TLS, L24 §5.1)                                                                                                                                                            |
| `guardrails.limits.stepsPerRun`, `guardrails.limits.attendedWallMinutes` | R40: per agent (L10 `max_steps_per_run`, `max_run_minutes`)                                                                                                                                                                                 |

Validation: unknown key → `settings.unknown_key`; schema failure → `settings.invalid_value` with
the Zod issue path; policy `S` keys through `settings.set` → `settings.forbidden`; a value equal to
the default deletes the row. Every write is a short transaction and emits `settings.changed`.

Derived defaults are resolved per read from `DefaultEnv`: `systemLanguages` and `osReducedMotion`
come from main's `os.environment` (headless: `[]` → `en`, `false`). The desktop's first-run
`locale` is pinned once, at the first boot, in `kernel_meta` `settings.firstRunLocale`, so the
`agentLocale` default does not follow later changes of `locale` or of the OS languages. The language
of the system at the last start is beside it (`settings.systemLocale`). A module that needs a language
at once, such as the prompt of an agent or a text for a chat outside of Koda, reads both through
`createLanguages` and never from a row alone (R5336). A stored
row its schema no longer accepts reads as the default. `system` (main's bridge client, the Core
itself) reads and writes the device keys of `local-desktop`.

### 5.2 Settings sections (final list)

`profile` (new) · `general` (+ group "Computer use", L23) · `appearance` · `language` ·
`notifications` · `shortcuts` · `permissions` (new: what the system allows, §5.14) · `providers` · `integrations` · `agents` (new: runs, channels,
archived agents) · `tasks` (new: task sources, L17 §9, R4103) · `automations` (new) · `memory` (new:
"Memory", L11) · `safety` (new: "Permissions & safety", L09) · `git` · `hosts` (new,
L24b) · `remote` (new, L24) · `labs` (new, L05) · `privacy` (+ group "Backups") · `about`. Settings
search indexes every row through `settings-index.ts`. Dismissing a settings dialog with Escape
returns keyboard focus to the control that opened it. If that control disappears, focus returns to
its picker.

### 5.3 Profile

The expanded and compact sidebar read the same local profile entry and acquire
the avatar through the authenticated blob resolver. Lock hides it immediately.
The shell also supplies the shared agent review to Settings so an archive import
requires the same review as a direct package (R398).

- Created on first boot with `name` from `git config --global user.name` if set, else the OS
  account's full name (`os.userInfo()` plus the platform full-name lookup), else the OS user
  name; `email` from `git config --global user.email` if set, else NULL. Nothing is asked.
- `profile.setAvatar` takes a local upload receipt. The worker crops an oriented image to a square,
  strips metadata and encodes a PNG up to 512 px and 1 MB. The Core consumes the receipt, replaces
  the `avatar` reference for `usr_local`, updates the profile and appends the feed change in one
  transaction. Clearing the avatar releases the same reference (R272). Profile reads and
  edits return a `koda-blob://` URL only for a syntactically valid local blob id. The blob
  reader independently checks ownership. A malformed value leaves the initials visible.
- Uses: the sidebar user menu (name, email, avatar), author prefill in the Git profile dialog
  (L20), `@you` mentions in channels, the label "You" in transcripts. The profile never leaves the
  machine except as commit author data when the user's Git profile uses it.
- **"Sign out" has no account to sign out of.** On the local desktop the user-menu item is
  replaced by **Quit Koda** (`mod+Q`, same quit gate as the window). On a paired device the item
  stays "Sign out" and means: revoke this device (`remote.devices.revoke` for itself, L24), wipe
  its keys and token from IndexedDB, and show the pairing screen.
- The user menu's "Profile" entry opens `/settings/profile` (name, email, avatar upload/remove).
  Submit only changed fields. An emptied email becomes NULL. On desktop the picker supplies a
  single file grant. A browser upload uses the selected bytes. Resolve the returned profile photo
  through the window's blob adapter and release unclaimed receipts on failure or cancellation (R368).
  A name edit and a photo change can overlap. Queue profile writes for the same local user.
  Once a photo is saved or removed, a read started before that change cannot undo it on screen.
  A change in another window also supersedes any older read (R446).
  The desktop proof checks a real decoded 512 × 512 photo before and after a reload.
  On failure distinguish chooser, profile, derivative and display states without recording
  file paths, identifiers, contents or URLs (R529). Include counts for retained PNGs and
  cancellations and check that the Core did not restart. Pass an oriented JPEG through the desktop Core, read the resulting PNG
  and its display image, and check the dimensions and the absence of EXIF data (R549).

### 5.4 Shortcuts

- The catalog (today `mocks/settings.ts`) moves to `src/contracts/shortcuts.ts`: `{ id, group,
labelKey, defaultKeys: { mac: string[]; other: string[] }, context: 'any' | 'chat' | 'code' |
'composer', scope: 'app' | 'global' }`. Labels become i18n keys. New global entries:

  | Id                  | Default macOS      | Default Windows/Linux | Owner                   |
  | ------------------- | ------------------ | --------------------- | ----------------------- |
  | `stop-computer-use` | `ctrl+alt+mod+K`   | `ctrl+alt+shift+S`    | L23 §5.7                |
  | `kill-switch`       | `ctrl+alt+shift+K` | `ctrl+alt+shift+K`    | L09 §5.16               |
  | `show-koda`         | unassigned         | unassigned            | main (focus the window) |

  The two defaults differ on purpose: L09's kill switch already uses `ctrl+alt+shift+K`
  everywhere, so the computer-use stop key cannot share it on Windows and Linux.

- Key grammar: modifiers `mod ctrl alt shift` plus one key from `A–Z 0–9 F1–F12 enter esc tab
space up down left right [ ] , . / \ ; ' \` - = @`. `mod` = Cmd on macOS, Ctrl elsewhere.
- A binding without a modifier is accepted only in contexts `chat`/`composer` and only for `esc`,
  `enter`, `up`, `/`, `@` (the catalog's own). A `global` shortcut needs ≥ 2 modifiers.
- Reserved (refused with `shortcut.reserved`): `mod+Q`, `mod+C/V/X/Z/A`, `mod+shift+Z`, macOS
  `mod+H`, `mod+M`, `mod+\``; Windows `alt+F4`; `tab` alone.
- Conflict: two shortcuts with equal keys whose contexts overlap (`any` overlaps all; a `global`
  shortcut overlaps every shortcut). The UI shows the warning; saving with `replace: true`
  unassigns the other one.
- `scope: 'global'` shortcuts are registered by main with `globalShortcut` (local desktop only,
  L01 bridge `os.globalShortcut.register`); a registration failure is reported on the row ("Used by
  another app") and, for `stop-computer-use`, blocks desktop use (L23 §5.7). The Core asks for the
  keys of the desktop app of this computer at the start and after each change, and gives the old ones
  back first. The row has `problem: 'taken'` while the last answer for the keys that are set now is a
  refusal. It is not stored. No answer, as from a main without this call, is no problem (R4732).
- Reset all = `settings.reset({ keys: ['shortcuts.overrides'] })`.

### 5.5 Language and region

- Supported locales: `en`, `pt-BR`. Core-produced text is keys plus parameters (L00 §4.5), so a
  language switch re-renders inbox items, errors and notices already stored.
- `locale` is per device (a phone can read Koda in another language than the desktop);
  `agentLocale` is per workspace because agents' prompts are shared. Changing `locale` on the
  desktop does not change `agentLocale`; the Language section shows both rows.
- Formatting uses `Intl` with `locale`, `dateFormat`, `timeFormat`, `timezone`. Durations and
  relative times follow `locale`. Every date and time of a screen comes from one place
  (`shared/lib/dates.ts`, through `useDates()`), and a lint rule refuses any other format, so a
  changed setting changes them all at once (R5400):
  - `dateFormat` orders the numbers of a date. A short date keeps that order and drops the year. With
    `auto` the language writes it, as in "Dec 24, 2026".
  - Names of days and months that are written out follow `locale` alone.
  - A day without a time, such as a due date in a list, is the same day in every zone.
  - `timezone` is an IANA name. `auto`, or a name that this system does not know, is the zone of this
    computer. "Today", "tomorrow at 9:00" and the greeting use that zone too.

### 5.6 Privacy and data

The data folder and its size come from `app.storageStats`. Privacy lists each image
grant with its prefix, supports revoking default and user grants, and never sends a
remote image request to build the list. Backups use the two `backup.*` settings and
the storage job stream. A wipe requires a localized typed confirmation followed by
the native confirmation. The optional workspace checkbox starts unchecked (R206).
Memory clearing remains visible with its availability until L11 provides its command.
On a paired device each action that the Core takes from its own computer only (export, check, rebuild,
the backup settings and files, adding agents, clearing memory, the wipe, the removal) shows "Do this on
your computer." in the place of its control; recounting and clearing the cache stay (R5733). In the
wipe dialog a host whose test was refused is "could not be checked", not one that does not answer.

- Koda collects no usage data. Crash reports are uploaded only when the user turns on **Send
  crash reports** (`diagnostics.crashUpload.enabled`, off by default, R65) to the endpoint in
  `diagnostics.crashUpload.endpoint`; the row shows what is sent, an example envelope
  (`app.previewCrashEnvelope`) and the last send status (`app.crashUploadStatus`); envelopes hold
  no content (L29 §5.9.2). The switch goes on in the dialog that shows both, and off at once
  (R5376). An import never brings the switch or the address with it (L02 §5.10, R5725). Crash dumps and logs stay in the data and logs folders (L29 §5.9.1).
  The Privacy section states this in one row ("Koda sends no usage data. Crash reports only if
  you turn them on") and offers **Export diagnostics…** (L29
  `app.exportDiagnostics`), which writes a zip the user can attach to a bug report; its dialog says
  what the zip gets, warns that crash dumps can contain fragments of conversations (crash dumps
  unchecked by default) and lists the files once it is written.
- "Remove Koda from this computer" in the danger zone calls `app.prepareRemoval` (L29 §5.11, R5377).
- The desktop requests `destination: { pick: true }` for interactive exports (R205). The
  selected path remains between main and the Core. Cancellation queues nothing. The UI
  waits for a `done` snapshot from `jobs.watch` before reporting a successful export.
- Export all data → L02 `storage.export` with a destination path grant minted by the Core from the
  save dialog (`os.pickSave`, L02 §9, L03 §5.8 path grants; `app.chooseFolder` is not used); the dialog
  warns that transcripts may contain secrets the user pasted.
- Recount storage waits for the job to finish before refreshing the measurements. Clear cache
  targets agent caches only. Show the returned number of bytes removed, even when zero.
- Clear memory for all agents opens a checklist covering every page of active and archived agents.
  Require each chosen name before submitting the individual L11 commands in order. Keep workspace
  memories and conversations. Report completed and failed agents and the actual number of deleted
  entries. Retrying addresses only failed agents. There is no combined transaction (R371).
- Delete all data → L02 `storage.wipe({ confirm: 'delete-all', alsoWorkspaceFiles })`; L02 §5.11
  owns the steps and their order. This document owns the dialog and the result:
  - the dialog lists what will happen before the typed confirmation: the vendor webhooks Koda
    registered for event triggers are deleted first (L18 `EventsPort.removeVendorHooks()`, L02
    §5.11 step 2), every integration and MCP grant is revoked at the vendor where possible (L15,
    L16), every paired device is revoked (L24),
    Koda's files on reachable SSH hosts are deleted (L24b), the login item is removed, and
    backups, crash reports, browser profiles, the downloaded browser, MCP package folders and managed runtimes for this profile (R1312), model
    caches and the updater cache are deleted; files under `workspaceFolder` and Koda-created
    worktrees are deleted only with the checkbox "Also delete files in ~/Koda" (default off);
  - main removes the login item and resets `launchAtLogin` before the restart (§5.7);
  - after the relaunch, onboarding shows once a result list from `storage.wipe`'s `results`
    (L02 §3, `{ step, target, ok, errorKey? }[]`):
    revocations that failed (with the vendor's page to revoke by hand), vendor webhooks to remove
    by hand ("remove by hand at <vendor>": `manual` hooks, the WhatsApp webhook), hosts that were
    unreachable (files left there), and anything that could not be deleted.
- Backups (new group): Automatic backups, Keep N, **Back up now** (`storage.backup`, L02),
  **Restore from backup…** (local-only; L02 restore; the Core restarts; vault notes per L03).
  The group states that content deleted after a backup stays in it until the backup rotates out
  (key `settings.privacy.backups_keep_deleted`, L02 §5.7).
- Nothing in the data directory, the vault or the login item depends on the app's code signature
  (R31); the macOS keychain case is handled by L03.

### 5.7 Login item

| Platform              | Mechanism                                                                                                                                                                    | Started how                     |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| macOS, signed track   | `app.setLoginItemSettings({ openAtLogin, type: 'mainAppService' })`                                                                                                          | hidden to the tray (`--hidden`) |
| macOS, unsigned track | write/remove `~/Library/LaunchAgents/dev.koda.app.plist` (`ProgramArguments` = the app executable + `--hidden`, `RunAtLoad` true); no dependency on the code signature (R31) | hidden to the tray              |
| Windows               | `app.setLoginItemSettings({ openAtLogin, args: ['--hidden'] })`                                                                                                              | hidden to the tray              |
| Linux                 | write/remove `~/.config/autostart/dev.koda.app.desktop` with `Exec=<own AppImage or binary> --hidden` (R5711)                                                                | hidden to the tray              |

The Core asks main to change the login item (`os.setLoginItem { openAtLogin }`) before it stores
the value; an answer `ok: false` fails the write with `settings.precondition`
(`params.reason = 'login_item'`) and the value stays as it was (§6); a headless Core fails with
`core.no_host`. A local-desktop `theme` change is sent to main as `os.setThemeSource` after commit
(a failure is only logged). At a start nothing changes, so the page sends its theme and
`translucentFrame` to main itself, before its first frame and after each change (`koda:window-look`,
ADR 0211). Until then main draws in the theme of the system. The track comes from the build manifest (L29 §2). When a macOS install moves from the unsigned to
the signed track, main registers the app service and then removes the LaunchAgent, at the first
start of the signed build that finds one. A LaunchAgent that macOS cannot replace stays. At a start
main also gives an entry of Linux or of a LaunchAgent the path that Koda has now, because an AppImage
can be moved. It makes no entry that was not there and leaves alone one that a desktop turned off with
`Hidden` or `X-GNOME-Autostart-enabled`, which counts as removed. After each change main reads the
entry again and answers `ok: false` when the system kept it as it was, as macOS does for an app that
the person forbade. Windows compares the whole command, so it is asked with `args: ['--hidden']` too,
and an entry that is off in the settings of Windows is off here. A build of a developer registers
nothing and answers `null` (R5625). At boot the Core asks main for the OS state (`os.getLoginItem` →
`{ openAtLogin: boolean | null }`, `null` where the track cannot tell); if the user removed the
login item in the OS, the setting is updated to `false` (by `system`, without a new
`os.setLoginItem`); an unknown answer or a headless Core keeps the setting. When the user enables the first schedule-triggered automation or
routine and `launchAtLogin` is off, a one-time prompt offers "Launch Koda at login so schedules
run" (L18); the default stays off.

### 5.8 Workspace folder change

The new path must be absolute, exist or be creatable, be writable, not be inside `userData`, the
data dir, a system directory (`/`, `/System`, `C:\Windows`, …) or another agent's output folder.
System directories are the filesystem root and, at or below them, `/System`, `/Library`,
`/Applications`, `/usr`, `/bin`, `/sbin`, `/etc`, `/dev`, `/proc`, `/sys`, `/boot` (Windows:
`Windows`, `Program Files`, `Program Files (x86)`, `ProgramData` under the root of any drive,
since Windows need not live on `C:`). Comparisons fold case on Windows and macOS; a refused path
is `settings.invalid_value` with `params.reason` (`not_absolute`, `root`, `system`, `data_dir`,
`agent_folder`, `not_writable`: the path or its nearest existing parent is not a writable
directory). The path, the data dir and agent folders are compared both as written and after
`realpath` of their nearest existing ancestor, so a symlink is refused like its target. In M1 any
change of `workspaceFolder` while a run is active is
`settings.precondition` (`params.reason = 'runs_active'`); the move itself needs L10's folder
relocation and lands with it.
Changing it applies to new output folders; the dialog offers "Move existing agent folders"
(default on), which runs only when no run is active (`settings.precondition` otherwise), moves
with progress, and updates L10/L14 paths in one transaction per agent. `git.worktreePath` and
`git.projectsFolder` follow the same validation.

### 5.9 Onboarding flow

| Step              | Real behaviour                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 Meet your team  | `onboarding.starterTeam` / `onboarding.createTeam` (L10) when leaving the step forward; idempotent per onboarding run; going back and changing picks archives agents created by this run that were deselected                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 2 Connect a model | vault branch first (§4.1). What is on this computer stands first, each with one button: the CLIs of vendors that are installed (L05 §9), and a local server that `providers.discoverLocal` finds (looked for while the first step shows). Under it is one field for a key or an address, a **Secure Form** field (L03), and the marks of the vendors. Pressing the mark of a vendor that has a program puts that program in the list ("Not on this computer yet", "Install and sign in"), before the field for its key. A vendor without a key for other programs has no field (R5917). The shape of a key names its brand; only a shape that several brands use asks whose it is. The test calls `providers.test({ draft: { brand, kind: 'api-key', secretFormId } })` (L04, timeout `providers.testTimeoutSeconds`, default 20 s). `ok` → `providers.addCredential({ connectionId, kind: 'api-key', label, secretFormId })` on the brand's seeded row from `providers.list` (a seeded row exists for every catalogue brand, L04 §2.1, so `addConnection` is not called: it would fail `provider.name_taken`; R101) and the step shows "Connected · N models". Auth errors → `invalid`; network/timeout → a new `error` state with Retry. A subscription works after its disclosure is accepted and L05's session probe found the login; both are asked for by the same button (L05 §9). A found local server adds a `local` connection. An address in the field: base URL + optional key → `providers.addConnection({ kind: 'custom' })` then `addCredential`, same test. A pasted key starts the test by itself (R5770). "I'll do this later" continues with nothing connected |
| 3 Ready, optional | folded at first (R5770). Show "Local search model" with the total manifest size from `memory.embeddingStatus.assets.e5.bytes`. Confirm the size and host before `memory.acceptModelDownload` (L11). Leaving the row untouched keeps text-only search until accepted in Settings → Memory. OCR has a separate download in Settings (R369)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 3 Ready           | "Open Koda" → `onboarding.complete({ skipped: false })` → the Core creates (or reuses) a DM with the workspace lead (L10) if one exists, else with the first created agent, and returns it as landing; with no agents the landing is `/agents`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Skip (any step)   | `onboarding.complete({ skipped: true })`; whatever was already saved stays; landing per `landingPage`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

The renderer replaces the constant `FIRST_CHAT = '/chat/launch'` with the returned landing.
`landingPage` maps to `/inbox`, `/chat`, `/tasks`, `/agents`; `last` uses the local desktop's
`nav.lastRoute`, else `/inbox`. A repeated `onboarding.complete` writes nothing and returns the
landing of the stored outcome (the DM is reused, so it is the same conversation).

`settings.importLegacy` keeps the values it left as `review` in `kernel_meta`
`settings.legacyReview` (list of `{ key, value }`, a `~/…` path made absolute under the home
directory); `settings.legacyReview` reads it, `dismissLegacyReview` removes entries, and a
`settings.set` of a listed key (the card's **Apply**) removes that entry. In the `skipped` list a
field is named by its legacy name (`badge`, `shortcutOverrides.<id>`); `applied` names target
keys. With a host attached the Core runs main's path (`legacy.readUiSettings`, L30 §5.10.1) once
at start-up, except in safe mode (L01 §5.3), where it waits for the next normal start.

### 5.10 About and updates

- Version, commit, build date, signing track and update mode come from `app.about` (build
  manifest, L29). A build without that file, such as one from a checkout, says what it knows: `commit`
  `null` (the UI shows "unknown"), `buildDate` the modification time of the Core's own file
  (`null` when that cannot be read), channel `dev`, track
  `unsigned`, update mode `off`. "Copy details" copies the full `app.about` block as text for bug reports.
- "Check for updates" drives `updates.check` (L29 §5.5) and shows its states. Install mode:
  checking → up to date / update available (version, notes link) → downloading (percent) → ready
  ("Restart to update", subject to the quit gate) / error. Notify mode (unsigned track, `deb`,
  `rpm`, portable): checking → up to date / "Version X is available" with **Download** (opens the
  release page in the browser) and the first-launch note for the OS. Dev builds show
  "Updates are off in development builds".
- Changelog, Source code and Licenses links use the repository URL from the build config (one
  constant, not hard-coded in the component): `package.json#repository`. License opens the `LICENSE`
  of the repository.
- "Third-party notices" opens the text that the package carries (L29 §5.12) with
  `app.revealPath { which: 'notices' }`. The Core alone knows its path. A build of the source has no
  such text, so the row is there only when `app.about` names the channel of a package, `stable` or
  `beta`.
- "Update by itself" (`updates.auto`) is shown only in install mode, and "Versions"
  (`updates.channel`) in both modes. A build of the source shows neither. A phone sees the state of the
  updater and can change nothing.
- New row: "Open logs folder" (`app.revealPath`). The folder of the crash reports and "Export
  diagnostics…" are in Privacy & data (§5.6), next to what they are about.

### 5.14 Permissions of the system

What macOS, Windows or a Wayland desktop has to allow for a feature of Koda, in one place (M12, R5920 to
R5929). The screens are in [16-permissions.md](../16-permissions.md), the decision in ADR 0216.

**The inventory.** Only what a feature uses today is in `OS_PERMISSIONS`:

| Kind            | The feature                                                      | Asked when                                           |
| --------------- | ---------------------------------------------------------------- | ---------------------------------------------------- |
| `microphone`    | dictation (L14 §5.5)                                             | the first press of the microphone                    |
| `screen`        | the picture of this computer (L23 §5.4)                          | the person presses the button, or a session needs it |
| `accessibility` | the clicks and keys of this computer (L23 §5.4)                  | as `screen`                                          |
| `notifications` | the notifications of L25 §5.9                                    | macOS asks with the first one                        |
| `files`         | projects and folders in Desktop, Documents and Downloads         | macOS asks when Koda first reads one                 |
| `localNetwork`  | hosts (L24b), phones (L24), local models (L04) and servers (L15) | macOS asks with the first connection                 |
| `loginItem`     | "Launch at login" (§5.7)                                         | never; macOS can switch it off later                 |

Not in it, because nothing needs it: **Full Disk Access** (Koda reads the folders a person chose),
**Input Monitoring** (the shortcuts use `globalShortcut`, and the stop path reads no keys), and
**Automation** (no feature sends Apple events, and the package has neither their usage text nor their
entitlement, so macOS refuses them to a script of an agent too).

**States.** `granted`, `denied`, `not-determined`, `restricted`, `stale` (the self-test of L23 §5.4 failed),
`needs-restart` (macOS allows the screen to the next Koda), `unknown` (the system does not tell) and
`off` (the login item while `launchAtLogin` is off). Main reads them with `os.permissions.read`. The Core
adds the two that only it knows: `stale`, and `denied` for notifications when the system refused the last
one (L25, R5664). Where main cannot read a kind, the list does not have it. A headless Core has an empty list.

**A request** (`os.permissions.request`) returns as soon as the person sees something:

1. `needs-restart` restarts Koda (L01 §5.5): `restarting`.
2. `granted`: nothing happens, `granted`.
3. The system never asked: main makes it ask, `asked`. For the microphone that is its own question
   (`os.microphone`), for the folders reading their names, and for the local network a UDP socket that is
   pointed at a random link-local address of each interface and sends nothing (TN3179). The second
   request for the local network goes on to 4, because macOS does not say what the person answered.
4. Else the guide opens beside System Settings: `guided`. Accessibility and the screen come together, the
   screen last. On Windows `ms-settings:` opens: `opened`.
5. Nothing to open, or it did not open: `unavailable`.

The Core sends `stale: true` when its self-test failed. Then an older grant counts only after it went
away once. `still` is "Reduce motion" of Koda (`appearance`), which main cannot read; that of macOS counts
without it. No request takes a path or an address from the renderer.

**A change.** Main watches only while the guide is open or a question of macOS is. It sends
`os.permissionsChanged`. The Core runs the self-test and invalidates the topics `app` and `computer`. The
settings page reads again when its window gets the focus, because macOS tells nobody about a switch that
the person moves.

## 6. Failure and recovery

| Failure                                                             | User sees                                                                                                     | Recovery             |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | -------------------- |
| `settings.set` rejected                                             | value rolls back; toast with the message key                                                                  | —                    |
| Core unavailable at boot                                            | boot-cache theme/locale; settings page shows skeletons                                                        | L01 supervisor       |
| Login item cannot be set (sandboxed Linux, read-only autostart dir) | row error "Couldn't change the login item"                                                                    | value stays false    |
| Global shortcut taken                                               | row warning                                                                                                   | rebind               |
| System Settings does not open (§5.14)                               | the row says so and asks the person to open it                                                                | the button again     |
| The guide loses its page or its addon (§5.14)                       | it closes, or stands at the edge of the screen and the person says "Done"                                     | the list reads again |
| Workspace folder not writable                                       | inline error under the row                                                                                    | —                    |
| OS keyring unavailable during onboarding                            | passphrase setup card before the key field (§4.1)                                                             | L03                  |
| Onboarding test fails                                               | `invalid` / `error` with Retry                                                                                | —                    |
| Onboarding interrupted                                              | restarts at step 1 next launch; providers and agents created stay; createTeam idempotency prevents duplicates | —                    |
| Delete-all step fails (revocation, unreachable host)                | result list after relaunch (§5.6)                                                                             | user acts by hand    |
| `workspace.leadAgentId` points to an archived or deleted agent      | cannot happen: L10 asks for another lead first                                                                | —                    |

## 7. Security

- Keys entered in onboarding go through the Secure Form; the renderer never holds the key after
  submit and never persists it (the reducer's `key` field is replaced by `secretFormId`).
- `local-only` policy for every setting that widens power, changes data location, deletes data or
  reaches the network: `launchAtLogin`, `permissionMode`, `workspaceFolder`, `git.worktreePath`,
  `git.projectsFolder`, `git.autoCleanupWorktrees`, `updates.*`, `backup.*`,
  `storage.workspaceLimitBytes`, `catalogue.networkRefresh`, `runs.autoResume`,
  `memory.embeddingDownloadAccepted`, `voice.dictationWith`, `usage.retentionDays`, `guardrails.*`, `remote.*`,
  `computer.*`, `labs.*`, `mcp.runtime.preferManaged`, `automations.relayWebhooks`,
  `automations.wakeToRun`, `diagnostics.crashUpload.*`, the `runtimes.*` limits, and `hosts.*`
  except `hosts.watchPollSeconds`; the `runtimes.*` flags and `guardrails.limits.*` are
  written only through their owners' local-only commands (L05 §5.10, L09 §3.2).
- The `guardrails.*` keys are integrity-protected as L09 §2.5 and L03 §5.14 decide (`mac` column
  of §2.1 over a per-row version, rows written through the path its Policy column names, always as a covered write, a widening only while
  the vault is unlocked, a row found unsigned, failing or replayed reset to the narrower of found and default
  and never signed as found, R74).
- `workspaceFolder` validation prevents pointing agents' write scope at system or app-data
  folders (L03 denylist applies on top).
- Avatar uploads are re-encoded to PNG by the Core (strips metadata, rejects non-images).
- Delete-all requires the literal confirm token in the command, so a replayed or remote call
  without it fails.

## 8. Performance

- `settings.all` is one indexed read (< 1 ms) and is part of the boot bundle (L01 `system.boot`),
  so no setting arrives after first paint.
- The boot cache removes the theme/language flash; target: zero frames painted with the wrong
  theme (L27 B4).
- Settings writes are single-row transactions; main applies effects asynchronously.

## 9. UI mapping

Confirm the global full-access preference without granting a CLI
acknowledgement. Runtime and target consent is collected only where the
chosen agent or session is known.

Labs exposes each CLI disclosure and the process, idle and turn limits.
Onboarding rechecks the selected CLI credential before making it the default
on its own connection. Keep the API key path available when detection, the
flag, the disclosure or sign-in is missing. A failed probe leaves the current
default intact.

| UI                                                                                | Feed / change required                                                                                                                                                                                                                                                                           |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `usePreferences` (`shared/preferences`)                                           | becomes a projection of `settings.all` (device + workspace keys) with optimistic writes via `settings.set`; `persist` to `koda.preferences` removed; boot cache added                                                                                                                            |
| `useSettingsStore` (`features/settings/lib/settings-store.ts`)                    | same; `storeLocally` removed; keys renamed `branchPrefix → git.branchPrefix` etc. in the store adapter only                                                                                                                                                                                      |
| Legacy `localStorage` stores                                                      | `koda.preferences` and `koda.settings` are imported once through `settings.importLegacy` (§3; mapping in L30 §5.10.1, R65), then deleted; wider-than-default values appear on the one-time "Settings from an earlier version" card                                                               |
| `GeneralSection`                                                                  | Workspace folder "Change" opens `app.chooseFolder` (the mock cycles fixed paths today); move dialog §5.8; Workspace lead select; Computer use group (L23)                                                                                                                                        |
| `ProvidersSection`, `HostsSection`, `DataLimits`                                  | the rows of §5.1 for retries, connection test, catalogue refresh, the four times of `hosts.*`, workspace limit, usage retention and online catalogue; a number out of range is not sent; `L` keys are disabled away from this computer (R5636)                                                   |
| `LanguageSection`                                                                 | new row "Agents reply in" (`agentLocale`)                                                                                                                                                                                                                                                        |
| `NotificationsSection`                                                            | Do not disturb as one object row; Escalate to paired devices after; idle threshold                                                                                                                                                                                                               |
| `PrivacySection`                                                                  | storage path and size from `app.storageStats` (the mock hard-codes 486 MB); Telemetry row replaced by "Send crash reports" (opt-in, endpoint, what is sent) and "What is collected" by the envelope field list (L29 §5.9.2) + Export diagnostics; Export/Clear/Delete wired; Backups group added |
| `AboutSection`                                                                    | real update states (install and notify modes); repo URL constant; logs/crash folder rows; Update channel and auto-update rows                                                                                                                                                                    |
| `ShortcutsSection`                                                                | `settings.shortcuts` / `settings.setShortcut`; reserved and conflict errors; global group (stop computer use, kill switch, show Koda)                                                                                                                                                            |
| **New** `ProfileSection`                                                          | `profile.get/update/setAvatar/clearAvatar` (route `/settings/profile` already used by the user menu)                                                                                                                                                                                             |
| **New** sections `agents`, `automations`, `memory`, `safety`, `labs`              | rows of §5.1 plus the "stored elsewhere" rows of their owners                                                                                                                                                                                                                                    |
| Sidebar `UserMenu`                                                                | name/email/avatar from `profile.get`; "Sign out" → "Quit Koda" on desktop, device revoke on remote                                                                                                                                                                                               |
| Onboarding (`onboarding-reducer.ts`, `KeyField`, `ConnectStep`, `OnboardingPage`) | `key` → `secretFormId`; `KeyStatus` gains `error`; vault branch; test via `providers.test`; an address asks for an optional key; a subscription gated per §5.9; local search model row; landing from `onboarding.complete`                                                                       |
| App start                                                                         | route to `/welcome` when `onboarding.status.firstRun`, but not on a paired phone (R4917)                                                                                                                                                                                                         |
| `services.session.user()` / `shortcuts()`                                         | replaced by `profile.get` / `settings.shortcuts`                                                                                                                                                                                                                                                 |

View type changes (R18): `User` gains `avatarUrl?`; `Shortcut` gains `context`, `scope` and
`defaultKeys`, and `labelKey` replaces `label`; `Preferences` gains `agentLocale` and the
`notifications.doNotDisturb` object, and loses `telemetry`. The screen spec
`docs/spec/13-settings.md` row "Telemetry" is replaced as in `PrivacySection` above.

## 10. Acceptance criteria

1. Every key in the registry has a Zod schema, default, scope, policy, owner and effect; a test
   fails if a row id in `settings-index.ts` has no registry key or "stored elsewhere"/"removed"
   mapping.
2. `settings.set('fontSize', 16)` returns `settings.invalid_value`; `settings.set('nope', 1)`
   returns `settings.unknown_key`; `settings.set('telemetry', true)` returns
   `settings.unknown_key`.
3. Setting a key to its default deletes its row; `settings.all` still returns the default.
4. Device-scope values set by `device:A` (including `locale`) are not visible to `local-desktop`
   and vice versa.
5. A `device:` principal calling `settings.set('launchAtLogin', true)` gets `rpc.forbidden`
   (`local_only`);
   `settings.set('runtimes.codex', true)` from `local-desktop` gets `settings.forbidden` (policy S).
6. Changing `locale` emits `settings.changed`; a stored inbox item renders in the new language
   without being rewritten; `agentLocale` is unchanged.
7. `launchAtLogin=true` calls the main bridge with `openAtLogin: true` (fake main); on Linux it
   writes the autostart file in a temp HOME; on a fake macOS unsigned-track build it writes the
   LaunchAgent plist; setting false removes them.
8. Changing `agentLocale` to `pt-BR` makes the next turn's system prompt use the `pt-BR` language
   line (fake model request recording, L07).
9. A fresh database reports `firstRun: true`; after `onboarding.complete` it reports false and a
   second `complete` with the same idempotency key returns the same landing.
10. Onboarding with the L28 §5.3 "Fake provider HTTP" fixture returning 401 shows `invalid`; with
    no answer (timeout) shows `error`;
    no key value appears in renderer state, RPC payloads or logs (canary scan).
11. `onboarding.complete` after creating `lead` returns a conversation with that agent; with no
    agents it returns route `/agents`.
12. `settings.setShortcut('new-chat', ['mod','Q'])` returns `shortcut.reserved`; binding two
    `any`-context shortcuts to the same keys returns `shortcut.conflict` unless `replace: true`;
    binding `stop-computer-use` to `kill-switch`'s keys returns `shortcut.conflict`.
13. Profile created on first boot uses `git config --global user.name` from a temp HOME fixture.
14. `storage.wipe` without the confirm token fails; with it, the app relaunches into onboarding,
    the login item is removed (fake main), `launchAtLogin` is false, the result list shows a
    scripted revocation failure, and files in `workspaceFolder` remain unless `alsoWorkspaceFiles`
    is true.
15. Changing `workspaceFolder` while a run is active returns `settings.precondition`.
16. Onboarding with the fake vault reporting `unavailable` shows the passphrase card before any key
    field; with `uninitialized` and a keyring it calls `vault.setup({ method: 'safe-storage' })`;
    with `unlocked` it shows key fields with no setup call. Choosing "I'll do this later" on the
    passphrase card shows `onboarding.vault_later_permissions`, and a later `folders.trust` fails
    `vault.unavailable`.
17. Docs check (part of `pnpm spec:coverage`, L28 §5.9): every key referenced as "setting `<key>`"
    or listed in a "Settings keys" table in any `docs/spec/logic/L*.md` exists in the registry or
    in the removed list; the check fails on an unknown name.
18. The first start lists the CLIs that are installed on this computer, and the one of a vendor whose mark was pressed,
    each with its state and its next step, before the field for a key. An installation of another machine is not in
    the list, and nothing of a vendor runs for a login before its disclosure is accepted.
19. With `memory.embeddingDownloadAccepted=false`, no request reaches the model download host
    (L28 §5.3 "Egress guard" fixture records no connection) and search runs text-only.
20. Every `hosts.*` and `computer.*` key named by L23 and L24b exists in the registry with the
    documented range: a value outside it (`hosts.maxOfflineHours = 0`, `computer.desktop.typeDelayMs
= 51`) fails with `settings.invalid_value`, and `settings.set` of `hosts.maxOfflineHours` from a
    `device:` principal gets `rpc.forbidden` (`local_only`).
21. Docs check (part of `pnpm spec:coverage`, L28 §5.9): every "range a–b" in an L-document has, in
    the same sentence or table row, a "setting `<key>`" that is in the registry, a backticked column
    name of a table, or the word "fixed"; the check fails on a range with none of them (edge3#25).
22. `settings.importLegacy` follows L30 §10 #31; a `permissionMode: 'full-access'` legacy value is
    not applied and appears in `settings.legacyReview`, and so do legacy `git.worktreePath` values
    (core4#14); a legacy `launchAtLogin` (`true` or `false`) is returned as `skipped` with reason
    `default` and never appears in the review; `dismissLegacyReview` empties it.
23. `diagnostics.crashUpload.enabled` is `false` on a fresh install; setting it from a `device:`
    principal gets `rpc.forbidden`; an `http://` non-loopback endpoint fails with
    `settings.invalid_value`.
24. A `guardrails.*` settings row edited in the database without a valid `mac` reads as its
    default and emits one `row_mac.invalid` (with L09 §10). The same row widened and marked
    `mac = 'unsigned'` boots as the registry default, signed, never as the widened value; a row
    copied back from an older valid state (old value, old MAC) is rejected as replayed; a widening
    `settings.set` of a `guardrails.*` key while the vault is locked fails with `vault.locked`, a
    narrowing one writes a `guardrail_narrowings` row and no settings row; after an import every
    `guardrails.*` row holds the narrower of the imported value and its registry default (R74,
    core4#1, core5#1).
25. `settings.reset` (round 8): of `onboarding.completedAt` or of a `guardrails.limits.*` key returns
    `settings.forbidden`; of a lengthened `guardrails.denylistExtra` with the vault locked returns
    `vault.locked` and changes nothing; with the vault unlocked it removes the row through a covered
    delete and the next boot reports no `row_mac.invalid`; `{ keys: ['theme', 'launchAtLogin'] }`
    from a `device:` principal returns `rpc.forbidden` (`local_only`) and leaves `theme` unchanged
    (atomic).
26. `profile.setAvatar` with a JPEG carrying EXIF stores a PNG with no metadata; a non-image upload
    returns `profile.avatar_invalid`.
27. `app.about` called by a `device:` principal returns only `version` and `contractVersion`;
    `onboarding.status` from a device with `read` succeeds.
28. `settings.set('workspaceFolder')` to the data dir, to `/` and to another agent's output folder
    returns `settings.invalid_value`; a move interrupted after the first agent leaves that agent on
    the new path and the others on the old one, each with matching L10 rows.
29. With the fake main reporting the login item absent at boot, `launchAtLogin` reads `false`.
30. `system.permissions.list` has each kind of §5.14 that main reads, `stale` after a failed self-test and
    `denied` for notifications after a refusal. Without a main it is empty. From a `device:` principal it
    returns `rpc.forbidden`.
31. A request for the microphone that macOS never asked for brings its question and opens no settings; after
    a refusal the guide opens. A request for the screen without Accessibility has both steps, the screen
    last. `os.permissionsChanged` runs the self-test and invalidates `app` and `computer`.

## 11. Open contract additions

Everything below is in the code since the freeze of M11 (checked name by name on 31 December 2026). The
list stays as the record of where each part came from. What could not be verified against a vendor or a
real machine is in `docs/testing/verify-log.md`. A new request goes here until its owner has taken it.

Applied: L05 §11 (`runtimes.maxProcesses`, `runtimes.idleProcessMinutes`,
`runtimes.turnCapMinutes`), L15 §11 (`mcp.runtime.preferManaged`), L18 §11 (`automations.wakeToRun`,
`automations.relayWebhooks`, `automations.eventPollSeconds`, `automations.reconcileMinutes`), L29
§11 (`diagnostics.crashUpload.*`), L23 (`computer.desktop.uinputOptIn`), L04 §11
(`providers.testTimeoutSeconds`), L30 §11 (`settings.importLegacy` and the `kernel_meta` key
`settings.legacyImportedAt`, §3), L09 §11 item 5 and L03 §11 (`mac` on `guardrails.*` rows, §2.1; §7
links L09 §2.5), L02 §11 (`settings.privacy.backups_keep_deleted`, §5.6). A sweep of every
L-document for setting keys found none missing from §5.1. Round 6 (R72, R74): the `mac` rule of
§2.1, §7 and #24 follow L03 §5.14 (never signed as found, per-row version, `vault.locked`, import
reset); the unsandboxed row of the "Stored elsewhere" table points at L09 `unsandboxed_targets`.
The host lease (`autonomy_max_offline_days`, default 30) and the orphan timer
(`autonomy_orphan_days`) are columns of L24b `hosts`, set per host, not registry keys. The
diagnostics export procedure is `app.exportDiagnostics` (L29), the only name. The `guardrails.*`
rows are the `COVERED_ROWS` entry of §2.1 (L03 §5.14 registry, `narrower` per L09 §2.5).

Round 8 requests, satisfied by their owners: L09 §2.5 states the two write paths (`guardrails.setLimits`
for the `limits.*` and `approvalExpiry.*` keys, policy `S`; `settings.set` for the other five, policy
`L`; both a covered write of L03 §5.14); L30 §5.10.1 and §10 #31 drop `launchAtLogin` from the
`review` list (mapping row "— (`default`)"); L28 §5.3 has the "Fake provider HTTP" and "Egress
guard" fixtures named by #10 and #19; L03 §4.1 creates the vault key at boot with a secure backend
(storage-secrets #2); L02 §9 takes the export destination as an `os.pickSave` grant (§5.6). Round 8
closing sweep: every dotted settings key read through settings in L01–L30 is in §5.1 (§5.1 rows
added in this sweep are listed under Contracts).

### Contracts (coordinator, at the owning milestone)

- Registry entries of §5.1 added in Round 5 and this pass (`runtimes.maxProcesses`,
  `runtimes.idleProcessMinutes`, `runtimes.turnCapMinutes`, `mcp.runtime.preferManaged`,
  `automations.eventPollSeconds`, `automations.reconcileMinutes`, `automations.relayWebhooks`,
  `automations.wakeToRun`, `diagnostics.crashUpload.enabled`, `diagnostics.crashUpload.endpoint`,
  `computer.desktop.uinputOptIn`, `providers.testTimeoutSeconds`) in `src/contracts/settings.ts`;
  procedures `settings.importLegacy`, `settings.legacyReview`, `settings.dismissLegacyReview`; the
  frozen UI-phase defaults in `src/contracts/legacy-settings.ts` (L30 §5.10.1); the `settings.mac`
  column migration.
- (round 8) `settings.reset` errors and `accessFor`; `onboarding.status` remote-allowed; message key
  `onboarding.vault_later_permissions` in `en.json`/`pt-BR.json`.
- Strings in `en.json`/`pt-BR.json` shown in Settings → Safety: `guardrails.reply_in_place_risk`
  (L09 §5.4, L16 §2.2) and `guardrails.anchor_unconfirmed.*` (L03 §5.14).
