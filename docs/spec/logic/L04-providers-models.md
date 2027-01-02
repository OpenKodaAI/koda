# L04 — Providers, models and capabilities

Milestone: M2 (catalogue, connections, profiles, effort, price rules), M6 (`cli` credentials, which
need L05), M8 (usage windows in the bar and in reports).

## 1. Purpose and scope

L04 specifies how Koda reaches models and what it knows about each one:

- **provider connections** of four kinds — `api-key`, `cli` (a subscription reached through the
  user's own agent CLI), `local` (Ollama, LM Studio) and `custom` (any OpenAI-compatible endpoint);
- **credentials**: several per connection (two API keys, or one key plus two CLI accounts);
- the real **connection test** and **model sync**;
- the **model catalogue**: a bundled models.dev snapshot, a background refresh, models reported by
  CLIs and local servers, and local overrides;
- the **`ModelProfile`**: modalities, tools, structured output, context window, max output, prompt
  caching, computer use, and the per-model **reasoning-effort levels** with their native mapping;
- how the UI effort control (`ReasoningEffort`, `EffortSlider`, `EffortPill`, `ModelSelect`) adapts
  to the profile, and how a saved effort the model lacks is rounded;
- `ModelDefaults` and role models, the fallback model and when it may cross a billing or provider
  boundary, retry and backoff;
- **versioned price rules** (L21 applies them to the ledger);
- **subscription plans**: the plan name and the monthly price the user entered, with their history;
- **subscription usage windows** and the source of every number, with an explicit `unknown`.

Out of scope: executing a turn (native loop and CLI runtimes, L05), runs, holds and the chat notice
rendering (L06), the ledger, plan cost in reports and usage alert rules (L21), the status bar (L22),
budgets (L09), secret storage (L03), embedding space selection (L11, L13).

Screens served: `/providers` (Providers and Models tabs, the field that connects a provider), every
`ModelSelect` and `EffortSlider` (agent editor Model section, agent creation, chat composer
`ModelPicker`, home settings tab, automations advanced fields), status-bar usage chips (via L22),
Reports Limits tab and plan tiles (via L21), onboarding "connect a provider" (L26).

## 2. Data model

All tables live in `koda.db` (L02). IDs follow L00 §4.1: `prv_` connection, `crd_` credential,
`prr_` price rule (R1; `prc_` is L06's process).

### 2.1 `provider_connections`

| Column                      | Type    | Null | Default | Notes                                                      |
| --------------------------- | ------- | ---- | ------- | ---------------------------------------------------------- |
| `id`                        | TEXT PK | no   |         | `prv_…`                                                    |
| `brand`                     | TEXT    | no   |         | `ProviderBrand` (§9.1 adds `copilot`, `acp`, test `fake`)  |
| `name`                      | TEXT    | no   |         | display name; unique (case-insensitive)                    |
| `base_url`                  | TEXT    | yes  | null    | null = brand default (`features/providers/lib/catalog.ts`) |
| `catalogue_provider`        | TEXT    | yes  | null    | models.dev provider id used for profiles (§5.3)            |
| `default_credential_id`     | TEXT    | yes  | null    | FK `provider_credentials.id` ON DELETE SET NULL            |
| `enabled`                   | INTEGER | no   | 1       | 0 hides the connection from pickers without deleting it    |
| `removable`                 | INTEGER | no   | 1       | 0 for the built-in brand rows the catalogue seeds          |
| `models_synced_at`          | INTEGER | yes  | null    | ms                                                         |
| `max_in_flight`             | INTEGER | no   | 4       | concurrent model calls, 1–32 (§5.10)                       |
| `max_concurrent_runs`       | INTEGER | yes  | null    | 1–16; null = 4, or 2 when the default credential is `cli`  |
| `created_at` / `updated_at` | INTEGER | no   |         | ms                                                         |

Index: `UNIQUE(lower(name))`. One row per catalogue brand is seeded on first run with no
credential (status `disconnected`); `custom`, `local` extras and ACP agents add rows. The brand
`fake` (deterministic fake model, L28) is registered only in test builds; the desktop build's Zod
schema rejects it.

R3284. Include GitHub Copilot in the same initial brand set as the other built-ins.
A normal boot adds missing brands once without publishing a user change. Preserve
user rows when the name is already taken or the connection limit is reached.
An explicit login then reports the name conflict or the limit. A CLI-only brand
accepts subscription logins and is ineligible for additional API connections.

### 2.2 `provider_credentials`

| Column                      | Type    | Null | Default      | Notes                                                                                                          |
| --------------------------- | ------- | ---- | ------------ | -------------------------------------------------------------------------------------------------------------- |
| `id`                        | TEXT PK | no   |              | `crd_…`                                                                                                        |
| `connection_id`             | TEXT    | no   |              | FK `provider_connections.id` ON DELETE CASCADE, indexed                                                        |
| `kind`                      | TEXT    | no   |              | `api-key` \| `cli` \| `local` \| `none` (custom endpoint without a key)                                        |
| `label`                     | TEXT    | no   |              | "Work key", "System login", "maya@acme.dev"                                                                    |
| `secret_id`                 | TEXT    | yes  | null         | `sec_…` (L03) for `api-key`; never the value                                                                   |
| `masked`                    | TEXT    | yes  | null         | `maskKey()` output, computed once on save                                                                      |
| `runtime`                   | TEXT    | yes  | null         | `cli` only: `claude-cli` \| `codex` \| `copilot` \| `acp` (L05)                                                |
| `config_dir`                | TEXT    | yes  | null         | `cli` only: isolated dir; null = the CLI's own default login ("System login")                                  |
| `host_id`                   | TEXT    | yes  | null         | CLI machine, null for this computer. No foreign key (R4477 replaces R2366): forgetting a host deletes its rows |
| `account`                   | TEXT    | yes  | null         | Nonsecret CLI account label reported by the login probe                                                        |
| `installation`              | TEXT    | yes  | null         | Installation identifier for the CLI login                                                                      |
| `status`                    | TEXT    | no   | `'untested'` | `untested` \| `ok` \| `error` \| `signed-out`                                                                  |
| `last_error`                | TEXT    | yes  | null         | `KodaError.code` of the last failure                                                                           |
| `last_tested_at`            | INTEGER | yes  | null         | ms                                                                                                             |
| `latency_ms`                | INTEGER | yes  | null         | last successful test                                                                                           |
| `plan_key`                  | TEXT    | yes  | null         | `cli` only: key in the bundled plan list (§2.8), if the user picked one                                        |
| `plan_name`                 | TEXT    | yes  | null         | as shown ("Max 20x")                                                                                           |
| `plan_name_source`          | TEXT    | yes  | null         | `runtime` (the CLI reported it) \| `user`                                                                      |
| `plan_monthly_micro`        | INTEGER | yes  | null         | price the user entered or confirmed, micro-USD; null = unknown (§5.11)                                         |
| `rotate_on_limit`           | INTEGER | no   | 0            | 1 = may be used when the default credential hits a limit (§5.9)                                                |
| `created_at` / `updated_at` | INTEGER | no   |              | ms                                                                                                             |

Indexes: `(connection_id)`; `UNIQUE(connection_id, label)`; one system login per runtime and machine:
`UNIQUE(runtime, IFNULL(host_id, ''))` where `kind = 'cli' AND config_dir IS NULL` (L05 §5.1).
M6 adds `host_id` before the M10 host registry so local logins and
logins on the test peer can coexist (R2366). Keep the existing local
rows at null. The `hst_local` installation key has no second spelling
in credential rows. Clear the account and installation projections on
replacement. M10 adds the host foreign key. The login grant covers the credential, connection,
installation, runtime, machine and
configuration directory. A replaced isolated CLI credential has an empty
`config_dir` and is signed out until freshly bound. Only null denotes a system login.
Never use the empty string as a path or fall back to the system login (R2347). The vault secret of an `api-key` credential is owned by it
(L03 owner `provider`, owner id the `crd_…` id; R102), so removing a credential deletes exactly its
secret and removing a connection deletes each credential's.

### 2.3 `models` (projection, rebuildable)

One row per (connection, model) Koda can call. Rebuilt by model sync (§5.4) from the merged
catalogue; the only user-owned column is `enabled`, which survives rebuilds.

| Column           | Type    | Null | Default | Notes                                                                           |
| ---------------- | ------- | ---- | ------- | ------------------------------------------------------------------------------- |
| `id`             | TEXT PK | no   |         | `<prv_id>:<slug>`; split at the **first** colon (slugs may contain `:` and `/`) |
| `connection_id`  | TEXT    | no   |         | FK ON DELETE CASCADE                                                            |
| `slug`           | TEXT    | no   |         | API identifier sent to the provider                                             |
| `catalogue_key`  | TEXT    | yes  | null    | `<models.dev provider>/<model id>`; null when unknown to the catalogue          |
| `profile_json`   | TEXT    | no   |         | `ModelProfile` (§2.6), Zod-validated                                            |
| `profile_source` | TEXT    | no   |         | `catalogue` \| `runtime` \| `local-server` \| `inferred` \| `override`          |
| `enabled`        | INTEGER | no   | 0       | user switch                                                                     |
| `available`      | INTEGER | no   | 1       | 0 = last sync did not list it (kept so agents referencing it still render)      |
| `price_rule_id`  | TEXT    | yes  | null    | current rule (§2.5); null = price unknown                                       |
| `synced_at`      | INTEGER | no   |         | ms                                                                              |

Indexes: `(connection_id, enabled)`, `(catalogue_key)`.

### 2.4 `catalogue_snapshots` and `model_overrides`

`catalogue_snapshots(id INTEGER PK, source TEXT 'bundled'|'remote', etag TEXT NULL, fetched_at
INTEGER, sha256 TEXT, body BLOB /* gzip JSON, filtered */, active INTEGER)` — at most 2 rows kept
(the bundled one and the last good remote). `model_overrides(catalogue_key TEXT PK, patch_json TEXT,
updated_at INTEGER)` — a JSON merge patch over a profile, written by the user (Models drawer
"Edit capabilities", advanced) or shipped in `resources/models.overrides.json` (Koda-maintained
corrections: `code` tags, effort lists models.dev lacks, CLI aliases).

### 2.5 `price_rules`

Append-only, versioned; L21 snapshots `(id, version)` on every ledger row. The first rule of each
`catalogue_key` gets `effective_from = 0`, so no call after install is unpriced through clock skew
(R102); later versions take effect at fetch or edit time. `providers.setPriceOverride` and
`providers.setModelOverride` accept only a key the catalogue has or a `models` row still carries
(else `provider.override_invalid`); a price override equal to the newest `user` rule appends nothing
and answers that rule's `{ id, version }`, so a retry does not add versions. `rule: null` takes the
price of the person back: it appends a `user` row whose `rule_json` is `null`, and that row and every
`user` row before it no longer take part in the choice. The rows stay, because a ledger row may name
one (R5597).

| Column           | Type    | Null | Notes                                                             |
| ---------------- | ------- | ---- | ----------------------------------------------------------------- |
| `id`             | TEXT PK | no   | `prr_…`                                                           |
| `catalogue_key`  | TEXT    | no   | indexed with `effective_from`                                     |
| `version`        | INTEGER | no   | 1, 2, … per `catalogue_key`                                       |
| `effective_from` | INTEGER | no   | ms; a call uses the newest rule with `effective_from ≤ call time` |
| `source`         | TEXT    | no   | `models.dev` \| `koda` (bundled corrections) \| `user`            |
| `rule_json`      | TEXT    | no   | `PriceRule` below                                                 |
| `created_at`     | INTEGER | no   |                                                                   |

```ts
type MicroPerMTok = number; // integer micro-USD per 1,000,000 tokens
interface PriceComponents {
  input: MicroPerMTok;
  output: MicroPerMTok; // output includes reasoning tokens
  cacheRead?: MicroPerMTok;
  cacheWrite5m?: MicroPerMTok;
  cacheWrite1h?: MicroPerMTok;
  audioIn?: MicroPerMTok;
  audioOut?: MicroPerMTok;
  imageIn?: { perImageMicro: number } | { perMTok: MicroPerMTok };
}
interface PriceRule {
  base: PriceComponents;
  /** Applies to the whole request when promptTokens > aboveTokens; highest matching tier wins. */
  tiers?: { aboveTokens: number; price: Partial<PriceComponents> }[];
  /** Per-call fees for server-side tools, keyed by tool kind. */
  toolFees?: Record<
    'web_search' | 'web_fetch' | 'code_execution' | 'file_search' | string,
    { perCallMicro?: number; perHourMicro?: number }
  >;
  currency: 'USD';
}
```

A price change in the refreshed catalogue inserts a new version; old versions are never edited, so
past ledger rows keep their cost. A rule with `source = 'user'` beats `models.dev` and `koda` for
the same key and time.

### 2.6 `ModelProfile` (stored in `models.profile_json`; contract type in `src/contracts`)

```ts
type EffortLevel = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra';
type NativeEffort =
  | { kind: 'effort'; param: string; value: string } // OpenAI reasoning.effort, Anthropic effort, xAI reasoning_effort
  | { kind: 'budget'; param: string; tokens: number } // Anthropic budget_tokens, Gemini thinkingBudget
  | { kind: 'level'; param: string; value: string } // Gemini thinkingLevel
  | { kind: 'toggle'; param: string; on: boolean } // DeepSeek / Ollama think
  | { kind: 'cli'; value: string }; // passed to the CLI runtime (L05)
interface ModelProfile {
  slug: string;
  name: string;
  family: string; // also selects L07's initial token-calibration ratio
  description?: string;
  kind: 'chat' | 'embedding' | 'transcription' | 'speech'; // pickers list `chat` only
  tier: 'flagship' | 'balanced' | 'fast' | 'local';
  input: ('text' | 'image' | 'audio' | 'video' | 'pdf')[];
  output: ('text' | 'image' | 'audio')[];
  pdfLimits?: { maxPages: number; maxBytes: number }; // when 'pdf' ∈ input (L14)
  embedding?: {
    // kind 'embedding' (L11 §5.6)
    dimensions: number;
    queryPrefix?: string;
    documentPrefix?: string;
    recallFloor: number; // minimum cosine for a vector hit to count
    vectorOnlyFloor: number; // minimum cosine for a hit found by vector only
  };
  tools: boolean;
  structuredOutput: boolean;
  code: boolean;
  contextWindow: number;
  maxOutput: number;
  maxInput?: number;
  promptCaching: 'none' | 'automatic' | 'explicit';
  cacheTtls: ('5m' | '1h')[]; // explicit caching only
  nativeCompaction: null | 'anthropic' | 'openai'; // L07
  contextEditing: boolean; // L07
  nativeToolSearch: boolean; // L07, L08
  tokenCountEndpoint: boolean; // L07
  webSearch: boolean; // provider-native web search tool (L08)
  computerUse: null | 'anthropic' | 'openai' | 'google'; // 'google' is treated as null until verified (L23)
  computerUseTool?: string; // native tool version, e.g. 'computer_toolset_20260801' (L23)
  computerUseScreenshot?: { maxW: number; maxH: number; maxPixels: number }; // defaults in L23 §5.3
  efforts: EffortLevel[]; // ascending; [] = no effort control
  defaultEffort: EffortLevel | null; // null iff efforts = []
  effortMap: Partial<Record<EffortLevel, NativeEffort>>;
  runtime: 'native' | 'claude-cli' | 'codex' | 'copilot' | 'acp';
  knowledgeCutoff?: string;
  releasedAt?: string;
  deprecated: boolean;
  openWeights: boolean;
}
```

Capability fields default to the "absent" value (`false`, `null`, omitted) when no source states
them; the Koda overrides file (§2.4) is where verified values for `nativeCompaction`,
`contextEditing`, `nativeToolSearch`, `tokenCountEndpoint`, `webSearch` and the computer-use fields
are maintained. A model whose `kind` is not `chat` never appears in `ModelSelect`; L11/L13 list
`embedding` models and L14 lists `transcription`/`speech` models through `providers.models({ kind })`.
Such a model has no switch on any screen, so it reads as `enabled` while its connection lists it: L11 and
L14 ask for it in their own place, with the consent and the estimate that are theirs (R5939).
There is no separate `nativeComputerTool` flag (L08 §11): `computerUse` plus `computerUseTool` carry
it.

Provider search is capability-gated (R249). The bundled direct Anthropic
`claude-opus-5-5` override follows the basic search example in the
[web search documentation](https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool).
For other direct catalogue chat profiles with tools, a boolean
`capabilities.server_tools.web_search.supported` in the
[Models API](https://platform.claude.com/docs/en/api/models/retrieve) can establish support at sync.
A reported false revokes the capability. A user can turn it off. A user patch alone cannot
introduce support, and a positive listing cannot replace a user's override. Local servers,
custom bases and other adapters remain ineligible. See the [M4 verification record](../../testing/verify-log.md#direct-provider-search) (R384).

Use the basic `web_search_20250305` server tool after L09 admission (R280, ADR 0040).
Preserve current-answer citations for exact validated results whose URLs pass redaction.
The [provider's continuation protocol](https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool)
requires retaining encrypted search content. Koda discards these handles and the encrypted
citation index. Later requests to the same model may include the verified untrusted result as
context, without a native continuation or a replay of the query. A fallback to a different
model omits those search parts. The ordinary conversation remains visible under L07.

`NativeEffort.param` is the dotted `providerOptions` path (§5.6): one to five identifiers
(`[A-Za-z][A-Za-z0-9]*`), never `__proto__`, `constructor` or `prototype`. Overrides, the Koda
overrides file and rows restored from an archive are untrusted input (§7): a patch or row that
fails the schema is ignored when read, and the path is never walked through an object's prototype.

### 2.7 `usage_windows` and `usage_window_history`

| Column          | Type    | Null | Notes                                                                       |
| --------------- | ------- | ---- | --------------------------------------------------------------------------- |
| `credential_id` | TEXT    | no   | FK ON DELETE CASCADE; PK with `window_key`                                  |
| `window_key`    | TEXT    | no   | `5h`, `week`, `opus-week`, `month`, `credits`                               |
| `label`         | TEXT    | no   | English fallback; UI translates `usageWindow.<key>`                         |
| `used`          | REAL    | yes  | 0–1; **null = unknown**                                                     |
| `peak_used`     | REAL    | yes  | highest `used` reported since the window period began; null = none reported |
| `resets_at`     | INTEGER | yes  | ms; null = unknown                                                          |
| `source`        | TEXT    | no   | `cli-event` \| `cli-request` \| `provider-api` \| `none`                    |
| `observed_at`   | INTEGER | yes  | ms of the last report                                                       |

`usage_window_history(credential_id, window_key, window_end INTEGER, peak_used REAL, PRIMARY KEY
(credential_id, window_key, window_end))` — one row written when a window resets (§4.3), from
`peak_used`, so the Reports Limits sparkline shows the last 7 real windows. Written only when
`peak_used` is not null. Retained 180 days. A new `resets_at` starts a period only when it is more
than 60 seconds from the stored one (R4407).

### 2.8 Plans: `plan_periods` and the bundled plan list

`resources/plans.json` (bundled, read-only): `{ key, brand, name, listMonthlyMicro, effectiveFrom
}[]` (Claude Pro, Max 5x, Max 20x; ChatGPT Plus, Pro; Copilot Pro, Pro+; SuperGrok…). The
committed file lists only the plans whose list price was checked on the vendor's pricing page at
its `effectiveFrom` (`docs/testing/verify-log.md`); a plan whose price could not be checked is left
out rather than guessed, and the dialog then has nothing to pre-fill (§1 rule 12). It is used
**only to pre-fill** the plan fields in the credential dialog; a bundled price is never stored as the
plan price until the user confirms it, because region, tax, annual and team pricing differ.

`plan_periods` — the history of what the user said they pay, so reports survive edits and credential
removal:

| Column          | Type    | Null | Notes                                                          |
| --------------- | ------- | ---- | -------------------------------------------------------------- |
| `id`            | INTEGER | no   | PK AUTOINCREMENT                                               |
| `credential_id` | TEXT    | no   | the credential id; **no FK** (the row outlives the credential) |
| `connection_id` | TEXT    | no   | snapshot, for grouping in reports                              |
| `plan_name`     | TEXT    | yes  | snapshot                                                       |
| `monthly_micro` | INTEGER | yes  | snapshot of `plan_monthly_micro`; null = unknown               |
| `valid_from`    | INTEGER | no   | ms                                                             |
| `valid_to`      | INTEGER | yes  | ms; null = current                                             |

Index `(connection_id, valid_from)`. A change of `plan_name` or `plan_monthly_micro` closes the open
row (`valid_to = now`) and opens a new one in the same transaction; removing the credential closes
its open row. Rows are never deleted while `usage_events` rows of the credential exist. L21 §5.9.3
reads this table for plan cost.

### 2.9 `model_defaults` (R99)

One row, `id = 1`, owned by model-policy; it holds the workspace `ModelDefaults` of §5.8 (the
settings registry has no keys for them, because each role needs its own `accessFor` and removal
re-resolution must run in the connection's transaction).

| Column                    | Type    | Null | Notes                                                                    |
| ------------------------- | ------- | ---- | ------------------------------------------------------------------------ |
| `id`                      | INTEGER | no   | PK, `CHECK (id = 1)`                                                     |
| `chat_model_id`           | TEXT    | yes  | a `models.id`; **no FK** (`models` is a rebuildable projection); §5.8    |
| `coding_model_id`         | TEXT    | yes  | same                                                                     |
| `fast_model_id`           | TEXT    | yes  | same; null = no `fast` default                                           |
| `title_model_id`          | TEXT    | yes  | same                                                                     |
| `fallback_model_id`       | TEXT    | yes  | §5.9                                                                     |
| `fallback_enabled`        | INTEGER | no   | 0/1, default 1                                                           |
| `fallback_allow_crossing` | INTEGER | no   | 0/1, default 0; a consent (§5.9), written `unsigned` until L03's row MAC |
| `effort`                  | TEXT    | no   | `CHECK` in the §5.6 ladder, with `ultra` since R5864; default `medium`   |
| `rev`                     | INTEGER | no   | +1 per change                                                            |
| `updated_at`              | INTEGER | no   | ms                                                                       |

The migration inserts the row with every model id null; `chat` and `coding` are filled when a
connection is first connected (§5.8). If this singleton is deleted outside the Core, reads use
the initial values with no crossing consent. L03 §5.14 reports the deletion and signs a fresh
singleton at those defaults. No model selection or consent is inferred from other rows.

## 3. Contract

R2388. Each model in a catalogue or provider view can carry the merged profile's
`runtime`. Use this field to select the CLI controls. A brand can serve multiple runtimes,
so an absent value is unknown.

Principal rules per L00 §4.2. Every command emits a change on topic `providers`.

| Name                             | Kind    | Input                                                                                              | Output                                                                                                                                                                                                                                         | Principal                                                                                                                                                                                                                                               | Errors                                                                                                                                             |
| -------------------------------- | ------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `providers.list`                 | query   | —                                                                                                  | `Provider[]` (view, §9)                                                                                                                                                                                                                        | remote-allowed                                                                                                                                                                                                                                          | —                                                                                                                                                  |
| `providers.models`               | query   | `{ connectionId?, enabledOnly?, kind? }` (`kind` default `chat`)                                   | `Model[]`                                                                                                                                                                                                                                      | remote-allowed                                                                                                                                                                                                                                          | —                                                                                                                                                  |
| `providers.modelUsage`           | query   | `{ modelId }`                                                                                      | `{ agents: { id, name, as: 'primary' \| 'fallback' }[], defaults: Role[] }`                                                                                                                                                                    | remote-allowed                                                                                                                                                                                                                                          | `provider.model_not_found`                                                                                                                         |
| `providers.subscriptionOptions`  | query   | —                                                                                                  | `{ brand, runtime, installed, signedIn, supported, flagEnabled, disclosureAccepted }[]` (L05 detection, onboarding)                                                                                                                            | local-only                                                                                                                                                                                                                                              | —                                                                                                                                                  |
| `providers.profile`              | query   | `{ modelId }`                                                                                      | `ModelProfile & { price: PriceRule \| null, sources, catalogueKey, priceSource }` (`sources`: the winning source per field, §5.3; `catalogueKey`: null when the catalogue does not list the model; `priceSource`: whose rule `price` is, §2.5) | remote-allowed                                                                                                                                                                                                                                          | `provider.model_not_found`                                                                                                                         |
| `providers.defaults`             | query   | —                                                                                                  | `ModelDefaults` (§5.8)                                                                                                                                                                                                                         | remote-allowed                                                                                                                                                                                                                                          | —                                                                                                                                                  |
| `providers.catalogue`            | query   | `{ brand }`                                                                                        | `Model[]` that would appear if connected (not-connected state)                                                                                                                                                                                 | remote-allowed                                                                                                                                                                                                                                          | —                                                                                                                                                  |
| `providers.addConnection`        | command | `{ kind: 'catalog' \| 'custom' \| 'local' \| 'acp', brand?, name, baseUrl?, acp?: AcpAgentInput }` | `Provider`                                                                                                                                                                                                                                     | local-only                                                                                                                                                                                                                                              | `provider.name_taken`, `provider.invalid_url`                                                                                                      |
| `providers.updateConnection`     | command | `{ id, name?, baseUrl?, enabled?, maxInFlight?, maxConcurrentRuns? }`                              | `Provider`                                                                                                                                                                                                                                     | local-only                                                                                                                                                                                                                                              | `provider.invalid_url`, `provider.not_found`, `provider.key_origin_changed` (§7)                                                                   |
| `providers.removeConnection`     | command | `{ id, force?: boolean }`                                                                          | `{ ok, unpinnedAgents: ID[] }` (R99)                                                                                                                                                                                                           | local-only                                                                                                                                                                                                                                              | `provider.not_removable`, `provider.in_use` (lists agents; `force: true` re-points them per §5.8)                                                  |
| `providers.addCredential`        | command | `{ connectionId, kind, label, secretFormId? }`                                                     | `Credential` view                                                                                                                                                                                                                              | local-only                                                                                                                                                                                                                                              | `provider.label_taken`                                                                                                                             |
| `providers.updateCredential`     | command | `{ id, label?, rotateOnLimit?, plan?: { key?, name?, monthlyUsd?: number \| null } }`              | `Credential`                                                                                                                                                                                                                                   | local-only                                                                                                                                                                                                                                              | `provider.plan_invalid`                                                                                                                            |
| `providers.setDefaultCredential` | command | `{ connectionId, credentialId }`                                                                   | `Provider`                                                                                                                                                                                                                                     | local-only                                                                                                                                                                                                                                              | —                                                                                                                                                  |
| `providers.removeCredential`     | command | `{ id, force?: boolean }`                                                                          | `{ ok, unpinnedAgents: ID[] }`                                                                                                                                                                                                                 | local-only                                                                                                                                                                                                                                              | `provider.in_use` (lists agents that pin it, §5.2; `force: true` clears their pin); secret deleted via L03; `cli` config dir deleted after confirm |
| `providers.test`                 | command | `{ credentialId }` or `{ draft: { brand, kind, baseUrl?, secretFormId? } }`                        | `{ ok: true, latencyMs, models: number } \| { ok: false, error: KodaError }`                                                                                                                                                                   | remote-with-approval                                                                                                                                                                                                                                    | never throws; error inside result                                                                                                                  |
| `providers.syncModels`           | command | `{ connectionId }`                                                                                 | `{ added, removed, updated }`                                                                                                                                                                                                                  | remote-allowed                                                                                                                                                                                                                                          | `provider.*` from §6                                                                                                                               |
| `providers.setModelEnabled`      | command | `{ modelId, enabled }`                                                                             | `Model`                                                                                                                                                                                                                                        | remote-allowed                                                                                                                                                                                                                                          | `provider.model_not_found`                                                                                                                         |
| `providers.setDefault`           | command | `{ role: 'chat'\|'coding'\|'fast'\|'title', modelId }` (`modelId` null clears `fast`/`title` only) | `ModelDefaults`                                                                                                                                                                                                                                | remote-allowed; `accessFor` (L01 §3.2): **local-only** for `fast` and `title` (the explicit role choice is the consent of §5.8); remote-with-approval for `chat` and `coding` when going from the current default to `modelId` is a crossing hop (§5.9) | `model.unavailable`, `rpc.forbidden`                                                                                                               |
| `providers.setFallback`          | command | `{ modelId \| null, enabled, allowCrossing? }`                                                     | `ModelDefaults`                                                                                                                                                                                                                                | local-only                                                                                                                                                                                                                                              | —                                                                                                                                                  |
| `providers.setDefaultEffort`     | command | `{ effort: EffortLevel }`                                                                          | `ModelDefaults`                                                                                                                                                                                                                                | remote-allowed                                                                                                                                                                                                                                          | —                                                                                                                                                  |
| `providers.resolveEffort`        | query   | `{ modelId, effort }`                                                                              | `{ effective: EffortLevel \| null, adjusted: boolean }`                                                                                                                                                                                        | remote-allowed                                                                                                                                                                                                                                          | —                                                                                                                                                  |
| `providers.setModelOverride`     | command | `{ catalogueKey, patch }`                                                                          | `ModelProfile`                                                                                                                                                                                                                                 | local-only                                                                                                                                                                                                                                              | `provider.override_invalid`                                                                                                                        |
| `providers.setPriceOverride`     | command | `{ catalogueKey, rule: PriceRule \| null }`                                                        | `{ id, version }`                                                                                                                                                                                                                              | local-only                                                                                                                                                                                                                                              | `provider.override_invalid`                                                                                                                        |
| `providers.discoverLocal`        | command | —                                                                                                  | `{ found: { brand, baseUrl, models: number }[] }`                                                                                                                                                                                              | local-only                                                                                                                                                                                                                                              | —                                                                                                                                                  |
| `providers.pullModel`            | command | `{ connectionId, slug }`                                                                           | `{ jobId }`                                                                                                                                                                                                                                    | local-only                                                                                                                                                                                                                                              | `provider.not_local`                                                                                                                               |
| `providers.pullProgress`         | stream  | `{ jobId }`                                                                                        | `{ status, completedBytes, totalBytes }`                                                                                                                                                                                                       | local-only                                                                                                                                                                                                                                              | `provider.pull_failed`                                                                                                                             |
| `providers.cancelPull`           | command | `{ jobId }`                                                                                        | `{ ok }`                                                                                                                                                                                                                                       | local-only                                                                                                                                                                                                                                              | `rpc.not_found` (not a live pull)                                                                                                                  |
| `providers.refreshCatalogue`     | command | —                                                                                                  | `{ changedModels, newPriceVersions }`                                                                                                                                                                                                          | local-only                                                                                                                                                                                                                                              | `provider.catalogue_invalid`                                                                                                                       |
| `providers.refreshUsage`         | command | `{ connectionId }`                                                                                 | `UsageWindow[]`                                                                                                                                                                                                                                | remote-allowed                                                                                                                                                                                                                                          | — (unknown stays unknown)                                                                                                                          |

`secretFormId` is the Secure Form handle (L03): the key goes from the form to the vault and never
crosses the RPC as a value.

`addConnection` and `addCredential` also fail `provider.limit_reached` (`params.limit`) at the §5.12
caps, as does `setModelEnabled` past 200 enabled models. A new ACP connection requires an explicit
agent definition and a separate L05 trust decision. Adding a CLI credential through Providers
creates an isolated login. Both transports resolve an ACP login only when the
connection has exactly one agent. Reject an API credential form on a CLI login.
Registering an agent through Providers creates the same untrusted record as
`runtimes.addAcpAgent`, with separate review before use (R3286).
Use `runtimes.addLogin` for a specific installation, system login or
host. Testing and syncing a CLI default calls its runtime probe with no provider API key. `removeConnection` with `force`
clears the pins of agents whose model or credential was on the connection; their model ids are
kept and show `modelStatus: 'missing'` (L10 §6): nothing is re-pointed to another provider (§7).
Commands that publish nothing new still return `CommandResult` (L00 §4.3); `providers.test` returns
its `{ ok, … }` as the command's `value`. Contract 0.3 (M2) carries every row above except
`providers.subscriptionOptions` (M6).

`resolveEffort` has no errors: a model id without a `models` row answers `{ effective: null,
adjusted: false }`, like a model with no effort control. `refreshCatalogue` also fails with the
network codes of the download (`provider.unreachable`, `provider.timeout`, …) when models.dev
cannot be reached; it fetches nothing and answers zero counts when network catalogue refresh is
off (§5.3).

Where this table is silent the real Core is the reference, and the web mock Core matches it
(contract suite, L28 §5.4; settled at the M2 renderer merge): `pullModel` needs an `ollama`
connection whose default credential is `local` (else `provider.not_local`, also for a seeded row
not connected yet); `setModelOverride` accepts a catalogue key no connection lists yet (the patch
merges over the catalogue entry, or over an empty profile for an unknown key) and fails
`provider.override_invalid` only when the merged profile breaks §2.6; `addCredential` answers the
saved row as `untested`, then runs the system test of §4.1, and a passing test of a connection
never synced starts its first sync (§5.4 "on connect").

`allowCrossing` on `setFallback` (and the agent's equivalent, L10) is the consent of §5.9; it is
`local-only` because it lets a run be billed or sent to another provider. The consent names the
fallback's provider: a `setFallback` without `allowCrossing` keeps it only when the new fallback
model is on the same connection as the verified one, and clears it otherwise. The signature
binds the consent to the fallback model. A same-provider edit transfers only a verified consent.
A local selection before vault setup can authorize that exact choice for this process only. No
consent is inferred from unsigned bytes on disk. For the same reason a
`fast` or `title` default is set only at `local-desktop` (§5.8), and a device's change of the `chat`
or `coding` default, or of an agent's model or credential (L10 §3.2), that would be a crossing hop
waits for a `remote_call` approval. With no current model (an agent without one, an unset `chat` or
`coding` default) the hop is measured from the model it resolves to now by §5.8 (the `chat`
default, for an unset `coding` or a model-less agent); when nothing resolves, it counts as
crossing.

**Internal ports** (not RPC; injected in `core/api/compose.ts`):

| Port                                           | Used by       | Returns                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `selectCredential(connectionId, agent)`        | L05, L06      | the credential for the next call by §5.2, or `null`                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `resolveRole(role, { forModelId?, agentId? })` | L06, L11      | `{ modelId, runtime }` callable one-shot by §5.8, limited to models reachable from `forModelId` (§5.8 "Boundary for one-shot calls"; `agentId` names the agent whose fallback counts for reachability), or `null` (the caller applies its degraded rule); `chat`/`coding` with nothing resolvable fail `provider.no_model`                                                                                                                                                                      |
| `isReachable(fromModelId, toModelId, agentId)` | L14, L19      | `true` when `toModelId` is reachable from `fromModelId` for a run of that agent by §5.9 "Reachable models" (not crossing, or the agent's or workspace fallback carrying `allowCrossing`); L14 §5.4 asks it for an attachment's transcription model, L19 §5.4 for `delegate { model }`                                                                                                                                                                                                           |
| `limitResetAt(credentialId)`                   | L06           | the earliest known `resets_at` of an exhausted window, or `null`; L06 stores it as `hold_until`                                                                                                                                                                                                                                                                                                                                                                                                 |
| `concurrency(connectionId)`                    | L06           | `{ maxInFlight, maxConcurrentRuns }` (defaults §2.1)                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `priceRuleAt(modelId, at)`                     | L21, L09      | `{ id, version, rule } \| null` (§2.5)                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `profile(modelId)`                             | all           | `ModelProfile`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `isCrossingHop(from, to)`                      | L05, L06, L10 | the §5.9 crossing rule over two `{ modelId, credentialId? }` ends (credential null = the connection's default); anything it cannot classify counts as crossing. `agents.update`'s and `providers.setDefault`'s `accessFor` rows use it                                                                                                                                                                                                                                                          |
| `DefaultsHooks`                                | L04 providers | called inside providers' own transaction: `onConnectionRemoved` (§5.8 re-resolution), `onFirstConnected` (once per connection, at its first connect of §5.4 step 4: R99 first flagship for unset `chat`/`coding`), `onModelsUsable` (the same fill, idempotent, after the user enables a model on, or a test passes for, a connected connection), `onModelsWithdrawn` (a `fast`/`title` model disabled or no longer listed becomes `null`); each changed role emits `provider.defaults_changed` |

**Domain events.** Persisted (listed in the catalogue, L18 §2.6): `provider.credential_failed
{ providerId, credentialId, code }` (a credential moved to `error` or `signed-out`),
`usage.limit_reached { providerId, credentialId, windowKey?, resetsAt? }` (a call failed with
`provider.usage_limit`, or a window reported `used = 1`), `provider.defaults_changed { role, fromModelId,
toModelId }` (§5.8; `toModelId` null when a `fast` or `title` default was cleared). Bus-only (not persisted; clients use the `providers` change topic):
`provider.connected`, `provider.disconnected`, `provider.models_synced`, `catalogue.refreshed`,
`price_rule.added`, `usage_window.updated { credentialId, windowKey, used, resetsAt }`,
`usage_window.reset { credentialId, windowKey, peakUsed }`. L04 evaluates no usage thresholds; the
"Notify me at N%" rule is L21's (§5.11).
Consumed: `runtime.usage_reported` and `runtime.rate_limit_reported` (L05), `secret.deleted` (L03).

## 4. State machines

### 4.1 Credential status

| State \ Event | test ok | test fails auth | test fails other                | call fails auth | CLI reports signed out | key replaced | removed |
| ------------- | ------- | --------------- | ------------------------------- | --------------- | ---------------------- | ------------ | ------- |
| `untested`    | `ok`    | `error`         | `error`; transient: `untested`¹ | `error`         | `signed-out`           | `untested`   | deleted |
| `ok`          | `ok`    | `error`         | `ok`¹                           | `error`         | `signed-out`           | `untested`   | deleted |
| `error`       | `ok`    | `error`         | `error`                         | `error`         | `signed-out`           | `untested`   | deleted |
| `signed-out`  | `ok`    | `signed-out`    | `signed-out`                    | `signed-out`    | `signed-out`           | —            | deleted |

¹ A transient failure (timeout, 5xx, rate limit) on an `ok` or `untested` credential does not flip
it (an `untested` one stays `untested`, §4.2); it is reported in the test result only. Triggers:
test = user (`providers.test`) or `system` after key save; call failures = `system` from the engine;
"key replaced" = user, and so is a change of the connection's effective base URL
(`updateConnection`, same origin for a stored key, §7), which moves every `ok` or `error` credential
of the connection to `untested` the same way: the last test was of another address. A credential in
`error` or `signed-out` is never selected for a run (§5.9).

### 4.2 Connection status (derived, shown as `Provider.status`)

`connected` if the default credential is `ok` or `untested` with a successful test in this boot;
`error` if the default credential is `error`/`signed-out`, or if credentials exist but none is the
default (action "Choose a default credential", §5.2); `disconnected` if there is no credential, or
if the default is `untested` with no successful test this boot (a transient failure leaves it
`untested`; a draft test that passed counts for the credential saved from that form). Local
connections: `connected` while the server answered within the last discovery round, else `error`
(key `provider.local_unreachable`).

### 4.3 Usage window

| State \ Event         | report with value            | report without value | `resets_at` passes (reset)                                                                                    | 15 min without report (cli-event source) | credential removed |
| --------------------- | ---------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ------------------ |
| `unknown` (used null) | `known`; `peak_used := used` | `unknown`            | — (`resets_at` is null)                                                                                       | `unknown`                                | deleted            |
| `known`               | `known`; `peak_used := max`  | `known`              | write history row from `peak_used`, then `used := null`, `peak_used := null`, `resets_at := null` → `unknown` | `stale`                                  | deleted            |
| `stale`               | `known`; `peak_used := max`  | `stale`              | same as `known` → `unknown`                                                                                   | `stale`                                  | deleted            |

`stale` keeps the last value and is shown with its age (L22). After a reset nothing has reported the
new period, so the window is `unknown` (never 0%) until the next report. A report whose `resets_at`
is later than the stored one starts a new period: the old period is closed first (history row), then
the report is applied. Only `system` triggers transitions; the reset is a scheduled check at
`resets_at` (kernel clock) and is re-evaluated at boot. A fresh window may reset
before the stale threshold. Each period contributes at most one peak for its
credential and window, including after recovery (R3266).

## 5. Rules and limits

### 5.1 Connection kinds

| Kind      | Brands                                                                                                                                                     | Calls go through                                                 | Auth                                          | Model list from                    |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | --------------------------------------------- | ---------------------------------- |
| `api-key` | anthropic, openai, google, xai, openrouter, mistral, deepseek, kimi and minimax (the key of a plan, R5915)                                                 | native runtime, AI SDK 7 provider package                        | key from vault, in the provider's header      | provider `GET /models` ∩ catalogue |
| `cli`     | the brand of each program in `AGENT_CLIS` (L05 §5.3): anthropic, openai, copilot, google, xai, mistral, kimi, qwen, minimax, opencode; acp (any ACP agent) | external runtime (L05)                                           | the CLI's own login; Koda never reads it      | the CLI (L05 §5.6) ∩ catalogue     |
| `local`   | ollama, custom (LM Studio preset)                                                                                                                          | native runtime, `ollama` provider or `@ai-sdk/openai-compatible` | none                                          | server API (§5.7)                  |
| `custom`  | custom                                                                                                                                                     | native runtime, `@ai-sdk/openai-compatible`                      | optional key (`api-key` credential) or `none` | `GET {baseUrl}/models`             |

`BRANDS[brand].credentialKinds` says which kinds a brand takes, and `supportsSubscription` is true when a program
of the vendor is in the table of L05 §5.3. Copilot, Qwen and OpenCode have only the program. DeepSeek and OpenRouter
have only the key: no subscription is offered for them, and `cli` is refused with
`provider.subscription_unsupported`. Google's plan works through the Antigravity CLI and never through the Gemini CLI
(vendor terms, ADR 0003, ADR 0215). Koda never handles a vendor's subscription tokens (ADR 0003). The program runs
only when the runtime's feature flag is on, and the page of the provider can turn it on (L05 §5.10, §9).

**Keys of a plan (R5915).** Kimi Code and the M Plan of MiniMax give a key that other programs may use. Each is a brand
with the address of the plan filled in (`https://api.kimi.ai/coding/v1`, `https://api.minimax.io/v1`) and speaks the wire
format of OpenAI. People in China change the address of Kimi to `https://api.kimi.com/coding/v1`. The catalogue lists the
price 0 for the models of a plan. The person pays by the month, so Koda stores no price and shows "Price unknown", never
"Free". Plans whose vendor names the tools that may use them (Z.ai, Alibaba) get no preset.

### 5.2 Several credentials per connection

- A connection holds 0–8 credentials; any mix of `api-key` and `cli` for brands that support both.
- At most one is the default (`default_credential_id`); adding the first makes it the default.
  Removing the default while others remain promotes none: the connection is `error` (§4.2) with the
  action "Choose a default credential" until `providers.setDefaultCredential`; no run silently
  moves to another credential: a run of an agent without a pin is held `credentials` (L06 §4.2, "a
  credential the run needs is missing") and released when a default is chosen. The send check
  accepts this case for an available model on an enabled connection. A run pinned to a remaining
  usable credential can proceed. The scheduler and native chat use the same selection, including
  live vault health, and the ledger records the credential used for each call.
- Removing a credential that agents pin (`agents.credential_id`) fails `provider.in_use` listing
  them; with `force: true` the pins are cleared in the same transaction (those agents then follow
  the rule above) and the result lists them in `unpinnedAgents`. A pin never dangles.
- A credential removal, including the cascade when removing its connection, records the deleted
  consent key in the same transaction (L03 §5.14 item 1). The Core signs the removal immediately
  after commit when unlocked, or during the next unlock.
- Agents use the connection's default unless the agent pins a credential (`agents.credential_id`,
  L10 §2). Each ledger row records the credential, so Reports split plan versus API spend per
  connection (L21).
- Credential selection for a call: pinned → default → (only if the chosen one is unavailable by
  §5.9 and the next has `rotate_on_limit = 1`) other credentials of the same connection in
  creation order. Rotation never crosses from `cli` to `api-key` silently: an `api-key`
  credential is eligible only if it has `rotate_on_limit = 1`, which the UI labels "Use this key
  when the subscription is at its limit (billed)".

Resolve the agent's verified pin on the destination connection for every attributed one-shot
or media request. A provider target must reject an unavailable explicit credential before sending.
Workspace calls and destinations outside the pinned connection use normal selection.

### 5.3 Catalogue

For embedding models use the default vector width verified for the API model id. Never
infer the width from an output-token limit. The six bundled embedding overrides specify
the dimension plus explicit recall and vector-only floors. Their initial thresholds, 0.35
and 0.50, follow the local search policy. They are Koda configuration and can be tuned
per model. A model with no embedding profile remains unavailable for indexing until the
profile is supplied. See [verification evidence](../../testing/verify-log.md#embedding-dimensions) (R328).

- **Bundled snapshot (R100):** a committed file. `pnpm catalogue:update` (`scripts/catalogue.ts`)
  downloads `https://models.dev/api.json`, keeps the providers in the brand map below plus their
  models, validates the result with the Core's own `parseModelsDev` (writing nothing when it fails)
  and writes `resources/catalogue.json.gz` (budget ≤ 600 KB
  gz); it is run by hand and the result committed, so builds need no network and are reproducible.
  CI and the build validate the committed file offline and fail if it does not parse (the unit test
  `src/core/catalogue/snapshot.test.ts` parses it with the Core's schema and merges every model).
- **models.dev shape (`m2-verify`):** provider map; per model `cost` (`input`, `output`,
  `cache_read`, `cache_write`, tier keys such as `context_over_200k`), `limit.context`/`output`,
  `modalities`, `tool_call`, `reasoning`, `reasoning_options`, `release_date`, `knowledge`,
  `open_weights`; package A's Zod schema follows the verified shape.
- **Brand → models.dev provider:** anthropic→`anthropic`, openai→`openai`, google→`google`,
  xai→`xai`, openrouter→`openrouter`, mistral→`mistral`, deepseek→`deepseek`, copilot→
  `github-copilot`, kimi→`kimi-code-plan-global`, minimax→`minimax-coding-plan`, ollama→`ollama` (when present;
  otherwise local-server data only). Qwen and OpenCode have none: their programs name the models.
- **Background refresh:** on boot + 60 s, then every 24 h (range 6–168 h, setting
  `catalogue.refreshHours`), `GET https://models.dev/api.json` with `If-None-Match`, timeout 15 s,
  body cap 25 MB, gzip accepted. The body is validated (entries whose `type` is a kind Koda does
  not map — `image`, `video`, `reranking`… — are skipped unread, so their shape cannot reject it); on any failure the previous snapshot stays
  active and the next try is in 1 h (max 3 failed tries per UTC day, counted in `kernel_meta`
  `catalogue.failuresToday`; after the third the next try is the regular interval or the next UTC
  day, whichever is later, also after a restart). Off when the user disables network catalogue refresh in Settings →
  Privacy (default on, setting `catalogue.networkRefresh`); off means no request at all, also for
  `providers.refreshCatalogue`. Until `sync_jobs` lands (M3) the schedule runs on the Core clock
  from boot.
- **Sync job:** the refresh registers the `sync_jobs` row `catalogue:models.dev` (L22 §2.1) and
  updates it on start (`running`), success (`idle`, `last_success_at`) and failure (`failing`,
  `last_error`, `network_error`), with `next_due_at` = the next scheduled refresh; it emits
  `sync_job.changed`. A boot ends a refresh that was running, and a refresh with the setting off
  removes the row. "Sync now" (L22) runs a refresh no more than once per 30 s. Model sync of
  connections (§5.4) is not a sync job (it is user-visible on the Providers page instead).
- **Merge order** (later wins, field by field): bundled snapshot < remote snapshot < Koda overrides
  file < runtime/local-server reported data < user overrides. Each field keeps its winning source
  for display in the drawer ("From the CLI", "Edited by you"). The levels that a program reported
  are stored on the row and are this layer until the next sync, also for a model that the vendor's
  API has too: what a screen reads and what a run reads are the same levels (R5861). Inside the overrides file the layers
  are per provider, then per models.dev `family` (on any provider that serves it), then per
  catalogue key.
- **Prompt caching.** A models.dev cache-read price maps to `promptCaching: 'automatic'` with no
  TTLs: a cache-write price does not mean the caller marks breakpoints (OpenAI lists one and caches
  by itself). `explicit` and its `cacheTtls` come only from the overrides file (the Anthropic
  provider and the Claude families). A TTL is listed only when its write price is known: `1h` is
  not listed while no price rule carries `cacheWrite1h` (L21 §5.3 would otherwise price it at the
  5 m rate and label the row `computed`).
- New price values from the refresh create a new `price_rules` version effective at fetch time.

### 5.4 Model sync

Apply user overrides by catalogue key even when the first sync occurs after the
override. Context limits and the model profile must agree on both transports (R381).

For connection C (on connect, on "Refresh models", on catalogue refresh, every 24 h for connected
connections, and once at the first start after an update that reads more from a list, R5868):

1. List models from C's source (§5.1). Timeout 15 s, max 2,000 models (OpenRouter is the largest).
   The 15 s covers the whole listing: Ollama's per-model `/api/show` calls run at most 4 at a time
   inside it, and a model whose details miss the deadline is listed with unknown capabilities.
   Background syncs (catalogue refresh, every 24 h) run per connection, so one slow server holds
   back no other.
2. For each listed slug, find the catalogue entry by `catalogue_provider/slug`, then by known alias
   (overrides file). An entry of the overrides file that states its `kind` counts as one too, for the
   models that models.dev lacks (OpenAI's `gpt-transcribe`, R5939). Found → `profile_source = catalogue`; not found → `inferred` profile: text in
   and out, `tools = true` only if the listing says so, `contextWindow` and `maxOutput` from the
   listing or 8,192 and 4,096, the levels of §5.6 that the listing states, price unknown. Anthropic's
   list states the limits and the levels of every model (`max_input_tokens`, `max_tokens`,
   `capabilities.effort`). A Claude model whose list says nothing about levels follows the rule of
   its version (§5.6). Every other unknown model has `efforts = []` (R5862).
3. Upsert rows; rows not listed get `available = 0` (never deleted while an agent, default or
   conversation references them).
4. On first connect only, enable: models the catalogue marks with `tier ∈ {flagship, balanced,
fast}` and not deprecated, at most 6; OpenRouter enables none (the user picks); local enables all.
   The first connect is the first sync that runs while C is `connected` (§4.1); a sync before
   that (OpenRouter lists without a key, Ollama answers before its credential is added) writes the
   rows disabled and does not use it up, and the first connected sync enables them as above.
   The first connect also fills an unset `chat`/`coding` default (§5.8, R99); it happens once per
   connection. Later, a model the user enables on a connected connection, or a test that passes
   for one, fills an unset `chat`/`coding` by the same rule (a first connect may enable nothing:
   OpenRouter, custom endpoints) without counting as another first connect.
5. Emit `provider.models_synced`. Sync is idempotent: a second run with the same inputs changes
   nothing and emits no change event.

Tier rule when the overrides file has no tier: `local` for local connections; else by output price
per MTok: ≥ $10 `flagship`, ≥ $2 `balanced`, below `fast`; unknown price → `balanced`.

### 5.5 Connection test

A credential form naming an existing connection can only probe that connection’s
brand and effective origin. The same client must submit, test and claim the form
for the selected connection (R741).

| Kind                              | Probe                                                                                                                                  | Cost                                                |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| `api-key`                         | `GET /models` (or brand equivalent: Anthropic `GET /v1/models`, Google `GET /v1beta/models`) with the key                              | free                                                |
| `api-key` OpenRouter (R100)       | `GET /api/v1/key` with the key: the public model list proves nothing about the key; the answer also feeds the `credits` window (§5.11) | free                                                |
| `api-key` without a list endpoint | one generation, `maxOutputTokens: 1`, cheapest enabled model                                                                           | ledger row, purpose `connection-test`               |
| `custom`                          | `GET {baseUrl}/models`; if 404, one 1-token generation with the first model the user typed                                             | as above                                            |
| `local`                           | Ollama `GET /api/version`; LM Studio `GET /v1/models`                                                                                  | free                                                |
| `cli`                             | L05 auth probe (installed ≠ signed in)                                                                                                 | ledger row, purpose `probe`, `source: subscription` |

List endpoints, auth headers and response shapes per brand, and that OpenRouter's model list needs
no key (so its probe is `/api/v1/key`), are `m2-verify`. Timeout: setting
`providers.testTimeoutSeconds` (int 5–60, default 20; L26). `latencyMs` is time to response headers. On success the result also
carries the number of models listed. Errors map to §6 codes; the raw provider message is kept in
`detail`, redacted (L03), never shown raw.

### 5.6 Effort levels and the UI

**Canonical ladder:** `none < minimal < low < medium < high < xhigh < max < ultra`. The UI type
`ReasoningEffort` is this ladder (§9).

`ultra` is what Codex lists above `max` ([ADR 0210](../../adr/0210-ultra-is-a-level.md)): the
thinking of `max`, and the program hands parts of the work to helpers by itself. It is chosen in
the same control, and it exists where Codex lists it. No vendor API takes it, so no API family
below maps it and a list that names it for an API loses it there.

**Per-model list:** `profile.efforts` is an ascending subset, taken from (in order) user override,
runtime report (Claude Code `initialize`, Codex `model/list`, ACP `thought_level` options; L05
§5.6), Koda overrides file, models.dev `reasoning_options`. A model with no reasoning control has
`efforts = []`. A program that lists a model and says nothing about its levels is not one that says
"none": the levels are then those of the catalogue without `none`, or those of the rule for Claude.

**The rule for Claude**, for a model that no list describes: a name that always means the newest
model of its line (`opus`, `sonnet`, `haiku`, `fable`) and version 4.7 and later take `low` to
`max`; version 4.6 takes the same without `xhigh`; older ones have no control. The vendor's
documentation gives the same rule by version.

**The models on sale** (read at the vendors on 2027-01-02; `effort-levels.test.ts` has this table
with the native call of each level):

| Model                                                              | API                                        | Claude Code, Codex      |
| ------------------------------------------------------------------ | ------------------------------------------ | ----------------------- |
| Claude Fable 5 and later, Opus 5.5 and later, Sonnet 5.5 and later | low … max                                  | low … max               |
| Claude Opus 4.7, 4.8 and 5, Sonnet 5, Haiku 5.5                    | none, low … max                            | low … max               |
| Claude Opus 4.6, Sonnet 4.6                                        | none, low, medium, high, max               | low, medium, high, max  |
| Claude Opus 4.5                                                    | none, low, medium, high (as a budget)      | as Claude Code lists it |
| Claude Haiku 4.5                                                   | none, low, medium, high, max (as a budget) | as Claude Code lists it |
| GPT-6.3 Astra, GPT-6.2 Astra and Sol, GPT-6.1 Sol, GPT-6 Astra     | low … max                                  | low … ultra             |
| GPT-6.1 Terra, GPT-6 Sol, GPT-5.6 Sol and Terra                    | none, low … max                            | low … ultra             |
| GPT-6 Luna, GPT-5.6 Luna                                           | none, low … max                            | low … max               |
| GPT-5.5                                                            | none, low … xhigh                          | low … xhigh             |

Sources: [effort in the Claude API](https://platform.claude.com/docs/en/build-with-claude/effort.md),
[its model list](https://platform.claude.com/docs/en/api/models/list.md),
[levels in Claude Code](https://code.claude.com/docs/en/model-config.md),
[reasoning in the OpenAI API](https://developers.openai.com/api/docs/guides/reasoning.md),
[the models of Codex](https://developers.openai.com/codex/models.md),
[the levels in the code of Codex](https://raw.githubusercontent.com/openai/codex/rust-v0.180.0/codex-rs/protocol/src/openai_models.rs)
and [models.dev](https://models.dev/api.json). `docs/testing/verify-log.md` has what each one says.

**Native mapping** (native runtime; the CLI mapping is L05 §5.6). Koda sends the exact native
parameter through `providerOptions` rather than the AI SDK `reasoning` shorthand, because
`providerOptions` is exact and the shorthand rounds silently. The exact keys per family under AI
SDK 7 are `m2-verify` (AC 9 asserts them against the fake provider).

| Family                                                                                      | Levels (typical)                                                | Native parameter                                                                                                          |
| ------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Anthropic, effort-capable (4.6 and later)                                                   | per model: none, low, medium, high, xhigh, max                  | `none` → thinking disabled; others → `effort: <level>` with adaptive thinking                                             |
| Anthropic, budget-only (also Opus 4.5, by the overrides file: it refuses adaptive thinking) | none, low, medium, high, max                                    | `thinking.budget_tokens`: low 4,096 · medium 10,000 · high 24,000 · max min(64,000, maxOutput − 4,096)                    |
| OpenAI reasoning models                                                                     | per model: none, minimal, low, medium, high, xhigh, max         | `reasoning.effort: <level>`                                                                                               |
| Google Gemini 3                                                                             | low, high (flash adds minimal, medium)                          | `thinkingConfig.thinkingLevel`                                                                                            |
| Google Gemini 2.5                                                                           | none, low, medium, high                                         | `thinkingBudget`: 0 · 2,048 · 8,192 · 24,576                                                                              |
| xAI                                                                                         | per model (`low`, `high`) or none                               | `reasoning_effort`                                                                                                        |
| DeepSeek                                                                                    | toggle-only: none, high; V4: none, low, high, max               | `none` → `thinking: { type: disabled }`; a toggle-only `high` → `thinking: { type: enabled }`; levels → `reasoningEffort` |
| Mistral                                                                                     | per model: none, low, medium, high, max                         | `reasoningEffort`                                                                                                         |
| OpenRouter                                                                                  | the routed model's list                                         | `reasoning.effort`                                                                                                        |
| Ollama                                                                                      | `thinking` capability → none, high; gpt-oss → low, medium, high | `think: false \| true \| <level>`                                                                                         |
| Custom endpoint                                                                             | [] unless the user sets a list in overrides                     | `reasoning_effort`                                                                                                        |

**`providerOptions` per family** (verified against the pinned SDK packages by AC 9's payload
test, `docs/testing/verify-log.md` item 3): Anthropic effort `{ anthropic: { effort, thinking: {
type: 'adaptive' } } }` → body `output_config.effort` and `thinking`; Anthropic `none` `{
anthropic: { thinking: { type: 'disabled' } } }`; Anthropic budget `{ anthropic: { thinking: {
type: 'enabled', budgetTokens } } }` → `thinking.budget_tokens`; OpenAI `{ openai: {
reasoningEffort } }` → `reasoning.effort` (Responses API); Gemini 3 `{ google: { thinkingConfig: {
thinkingLevel } } }` and 2.5 `{ google: { thinkingConfig: { thinkingBudget } } }` →
`generationConfig.thinkingConfig`; xAI `{ xai: { reasoningEffort } }` → `reasoning.effort`
(Responses API); DeepSeek `{ deepseek: { thinking: { type } } }` → `thinking` for `none` and the
toggle-only `high`, `{ deepseek: { reasoningEffort } }` → `reasoning_effort` for a level; Mistral `{
mistral: { reasoningEffort } }` → `reasoning_effort` (both checked against the pinned
`@ai-sdk/deepseek` and `@ai-sdk/mistral` declarations); OpenRouter `{
openrouter: { reasoning: { effort } } }` → `reasoning.effort`; Ollama `{ ollama: { think } }` →
`think`; custom `{ openaiCompatible: { reasoningEffort } }` → `reasoning_effort`.

**Rounding a saved effort.** `resolveEffort(saved, efforts)`:

1. `efforts = []` → `null` (nothing is sent; the stored value is kept untouched).
2. `saved ∈ efforts` → `saved`.
3. Else the level with the smallest ladder distance; ties go to the **lower** level (cheaper, and
   matches the AI SDK convention). While another level exists, no value rounds to `none`, which
   turns thinking off, or to `ultra`, which starts helpers that nobody asked for. `ultra` itself
   becomes the highest level of a model without it.

Where it applies:

- **Changing the model in an editor** (agent, composer, template, automation, defaults): the UI
  calls `providers.resolveEffort`; if `adjusted`, the draft effort becomes the effective level and
  a toast says `effort.adjusted { from, to, model }`. What is saved is the effective level.
- **At run time** (fallback, model removed, profile changed after a catalogue refresh): the run
  uses the effective level, records it on the step, and L06 appends a `model.effort_adjusted`
  notice once per session. The agent's stored effort is not rewritten.

### 5.7 Local server discovery

| Server    | Probe                                                             | Models          | Profile data                                                                                                   |
| --------- | ----------------------------------------------------------------- | --------------- | -------------------------------------------------------------------------------------------------------------- |
| Ollama    | `GET http://127.0.0.1:11434/api/version`                          | `GET /api/tags` | `POST /api/show` → `model_info.*.context_length`, `capabilities` (`tools`, `vision`, `thinking`, `completion`) |
| LM Studio | `GET http://127.0.0.1:1234/api/v0/models` (fallback `/v1/models`) | same            | `max_context_length`, `type` (`vlm` → image input), `state` (`loaded`)                                         |

- Ollama's `/api/version`, `/api/tags`, `/api/show` (`capabilities`, `context_length`) and
  `/api/pull` stream, LM Studio's `/api/v0/models` fields, and whether Ollama's OpenAI-compatible
  endpoint carries `think` (which decides the Ollama adapter) are `m2-verify`. M2 decision,
  provisional until that check: the Ollama adapter is `@ai-sdk/openai-compatible` at
  `{baseUrl}/v1`; the effort fragment `{ ollama: { think } }` is passed through unchanged as the
  body field `think`. LM Studio falls back to `/v1/models` only when `/api/v0/models` answers
  with an HTTP error, never after a timeout or a refused connection.
- Probes only loopback (`127.0.0.1`, `::1`, as literals, never `localhost`); timeout 800 ms per
  target, for all its requests (Ollama's version probe and listing share it); on boot, when
  `/providers` opens, and every 60 s while that page is visible. A LAN server is added by hand as
  `local` with a URL and is probed with the same calls but a 3 s timeout.
- A found server with no connection stands above the field on `/providers`, with "Use"; Koda never creates a
  connection without the user's click.
- "Pull a model" (Ollama only): `POST /api/pull { model, stream: true }`; progress is relayed on
  `providers.pullProgress`; one pull at a time per server; on success a sync runs. Cancellable:
  cancelling its job (the module's `cancelPull(jobId)`, or the job queue's cancel) aborts the
  request and its progress stream at once and leaves the job `cancelled` with no sync; the Core
  stopping (`core.stopping`) aborts a running pull too (its lease is recovered at the next boot).
  An abort reaches the response body, not only the wait for headers. The user's "Cancel" on the
  progress row calls `providers.cancelPull { jobId }` (§3). A subscriber sees the final `cancelled`
  snapshot followed by a completed stream, and cancelling the same finished job again returns
  `rpc.not_found` on both transports.
- Local models: price rule none, `tier = local`, ledger `source = local`, cost 0 (L21).

### 5.8 `ModelDefaults`

```ts
interface ModelDefaults {
  // contract (extends the existing UI type; §9.1)
  chat: ID | null; // null until a connection is first connected (R99)
  coding: ID | null;
  fast: ID | null;
  title: ID | null;
  fallback: { modelId: ID | null; enabled: boolean; allowCrossing: boolean }; // §5.9
  effort: EffortLevel; // default for new agents and conversations; default 'medium'
}
```

| Role     | Used for                                                                      | Call shape |
| -------- | ----------------------------------------------------------------------------- | ---------- |
| `chat`   | new agents and conversations without a model; DM agents created in onboarding | agent runs |
| `coding` | agents created from Code and code sessions without an agent model             | agent runs |
| `fast`   | memory consolidation (L11), who of a channel answers a message (L19 §5.1.1)   | one-shot   |
| `title`  | conversation and session titles, handoff summaries (L06)                      | one-shot   |

On a fresh install `chat` and `coding` are null. When a connection is connected for the first time
and either is null, model-policy sets it to that connection's first enabled `flagship` model (else
its first enabled model) and emits `provider.defaults_changed`. While either is still null, the same
fill runs when the user enables a model on a connected connection and when a connection test passes
on a connection that is then `connected`: a first sync can enable nothing (OpenRouter, a custom
endpoint, models outside the catalogue) or run before the credential's test passed, and the roles
must not stay null for good while a model is enabled.

No role serves automation prechecks: prechecks make no model call (L18, R22). Compaction uses the
**session's own model** (it already fits the context and reuses the prompt cache; L07), or, for a
model switch, the previous or the new model of that switch (L07 §5.5 `window_change`). Both are
models the user chose for that session, so compaction never sends a session to a model outside
§5.9's reachability and uses no role model. Titles and handoff summaries use the `title` role
within "Boundary for one-shot calls" below (L06 §5.8, §5.10).

**One-shot role calls.** `fast` and `title` are single completions without tools, run outside any
agent turn. A model qualifies for a one-shot role only if its runtime can make such a call: `native`
always; a CLI runtime only when L05 declares the runtime capability `oneShot = true` for it. Role
resolution (`resolveRole`) skips models that do not qualify.

**Mixed credentials (R3380).** Resolve the pin for the destination connection before
consulting the model profile. A CLI login can serve a shared slug even if the
default credential populated a native profile. Require a current verified local
installation for that exact login, account revision and connection, with a tested
version that supports one-shot calls. A missing pin, signed-out login, mismatched
installation or CLI profile without a matching subscription cannot authorize a
native call. The normal role boundary below still applies. Resolve these facts
again on every call, including after a failure.

Resolution when a role's model is missing, disabled, not qualified or its connection is not
`connected`: role → `chat` (if it qualifies) → the first enabled qualifying model with
`tier = flagship` of the first connected connection in list order → for `chat`/`coding`, error
`provider.no_model`; for `fast`/`title`, `null`, and the feature uses its **degraded rule**:

| Feature                    | Degraded rule when no one-shot model exists                                       |
| -------------------------- | --------------------------------------------------------------------------------- |
| conversation/session title | the first 60 characters of the first user message, cut at a word boundary (L06)   |
| handoff summary            | the last message, truncated to 8,000 characters, plus L06's last 6 messages (L06) |
| memory consolidation       | skipped (L11)                                                                     |
| who answers in a channel   | the members that the message names, else the lead (L19 §5.1.1)                    |

**Boundary for one-shot calls** (§7). A one-shot call made for a session or an agent (a title or
handoff summary of a session, L06; who answers in a channel, L19 §5.1.1, with P = the lead's model;
consolidation of an agent's memory, L11 §5.7; the transcript of
a session's audio attachment, L14 §5.4) is limited to models **reachable** (§5.9) with P = that
session's or agent's current model:

1. A role model the user set explicitly for `fast` or `title` is the consent for that role and is
   used even when it is not reachable. `providers.setDefault` for these two roles is `local-only`
   (§3), and the page names the provider next to each ("Titles and summaries of every
   conversation are sent to {provider}", "Every agent's memory is consolidated by {provider}"; keys
   `providers.role_consent.title`, `providers.role_consent.fast`). For an attachment's transcript
   the consent is the user's "Transcribe with {provider}" on that attachment (L14 §5.4).
2. The fall-through steps (`chat`, then the first flagship) are used only when the model they
   resolve to is reachable from P.
3. Otherwise the call uses P itself when P qualifies for one-shot, else the degraded rule below.

`resolveRole(role, { forModelId })` applies this rule with P = `forModelId`; without it (no session
or agent behind the call) it resolves by the chain above.

A subscription-only user (only `cli` credentials, none with `oneShot`) therefore gets heuristic
titles and no consolidation, and makes no hidden API call. When a connection is removed, `chat` and
`coding` defaults that pointed to it are re-resolved by this chain. A `fast` or `title` default that
pointed to the removed connection (or to a model that is disabled or removed) becomes `null`, never
another model: the role then resolves per call by "Boundary for one-shot calls" above, which falls
back to the session's or agent's own model or the degraded rule, so no one-shot call reaches a
provider the user did not choose for that role. `provider.defaults_changed` is emitted per changed
role (`toModelId` null for a cleared `fast`/`title`; L25 turns it into an inbox item naming the old
and new model).

### 5.9 Fallback model

The composed fallback proof waits for a committed terminal run before inspecting requests and
model-specific receipts. A run still working at an intermediate poll is not a fallback verdict (R524).

**Triggers** (after retries in §5.10 are exhausted, or immediately where marked):

| Failure                                                         | Fallback?                              |
| --------------------------------------------------------------- | -------------------------------------- |
| subscription usage limit reached (`provider.usage_limit`)       | yes, immediately                       |
| rate limited with `retry-after` > 60 s or retries exhausted     | yes                                    |
| billing / insufficient quota (`provider.billing`)               | yes, immediately                       |
| auth failed / signed out                                        | yes, immediately; credential → `error` |
| timeout or overloaded after retries                             | yes                                    |
| model not available / deprecated (`provider.model_unavailable`) | yes, immediately                       |
| context overflow                                                | no (L07 compacts)                      |
| content filtered / refusal                                      | no                                     |
| invalid request (400 other than the above)                      | no                                     |
| user cancel                                                     | no                                     |

**Chain:** credential rotation (§5.2) → agent fallback model (`agents.fallback_model_id`, L10) →
workspace fallback (`defaults.fallback` when `enabled`) → none. At most 2 model hops per run; a
model already tried in this run is skipped. The fallback model's effort is rounded by §5.6. Each
switch appends a `model.fallback { from, to, reason }` session event that renders as a quiet chat
notice (L06).

Native chat evaluates the policy after the last attempt of each failed call
([ADR 0013](../../adr/0013-native-fallback-routing.md)). A rotation keeps
the model and excludes rejected credentials for this dispatch on that model. Model hops use the
persisted `model.fallback` events to enforce the two-hop bound across pauses and recovery. A hop
changes the active run's model and connection, then checks the destination's available slots and
starts the next step with that profile's context, budget and effective effort. The next run uses
the conversation and agent choices. When rounding changes a supported effort, only its first
adjustment in the session adds an event and a notice. A model with no effort support receives no
effort and records a null effective effort.

**Crossing a billing or provider boundary.** A hop is _crossing_ when the target model's
connection differs from the current one, or when the current call is on a `subscription` or `local`
source (L21 `source`) and the target is on an `api-key` or `custom` credential (billed). A crossing
hop happens automatically only when the fallback that proposes it carries `allowCrossing = true`
(workspace: `defaults.fallback.allowCrossing`; agent: L10's fallback consent column). The UI sets it
with a switch labelled "May be billed, and may send this conversation to {provider}" next to each
fallback picker (`/providers` → Models, agent Model section); default off. Without it the crossing hop is
skipped exactly like a missing fallback. Credential rotation follows the same rule through
`rotate_on_limit` (§5.2). Unattended runs (L09 §5.14) follow the same rule; there is no path by
which an unattended run reaches a billed or different-provider model without that flag.
Native chat reads each proposal's verified consent before the hop. The sender checks consent
again for a crossing hop and for a rotated credential before each request, including after a
hold or backoff. A blocked model hop records `model.fallback_blocked` and a translated notice.
Verify the grant, notice and usage ledger at the first committed hold or terminal state
for the submitted run. Subscribe before submission so a quick decision and a slow
filesystem exercise the same assertion (R388).
Revocation during backoff stops the next request before any provider or ledger call.

**Failed CLI turns** (R3500, R3501). Apply the same consent, cooldown and hop rules to a
terminal subscription refusal (L05 §3.2). Use the executing host's pinned login for the
usage row, window lookup and cooldown. Reaching 100% alone does not start a hop.
Unlike a native model call, a CLI turn can execute tools before a refusal. Before any automatic
handoff or retry, check this turn's effects (L06 §5.8). Keep the cooldown even if the run
cannot retry. See [ADR 0170](../../adr/0170-cli-quota-handoff.md).

**Reachable models** (R57). A model M is _reachable_ from a run whose current model is P when the
hop P → M is not crossing, or M is the run's agent fallback model (or the workspace fallback, for a
run whose agent has none) and that fallback carries `allowCrossing = true`. Every path by which a
model chooses another model is limited to reachable models: `delegate { model }` (L19 §5.4,
refused with `worker.model_not_allowed`) is the only such path in M7; a new one must cite this
rule.

**Host runs** (R50, R70 (1)). A run executing on a remote-core host uses this whole section: the
same triggers, chain, hop limit, crossing rule and end-of-chain holds. The desktop builds the chain
when it dispatches the run (L24b §5.15 "Models"): the primary, the agent fallback, the workspace
fallback and the role models, in this section's order, each hop included only when it is reachable
by the rule above (a crossing hop only with its `allowCrossing`), each with its credential ref and
price rules. The host Core's L04 then applies fallback, retries and `model.*` events exactly as here;
those events reach the desktop through the mirror (L24b §5.16). A model the bundle does not list is
never called on the host. Differences, each a consequence of where the run is, not a limit on it:

- A `cli` hop is included when the host's own CLI runtime is signed in (L24b §5.31, R59); it uses
  the host's login, never a token from the desktop (ADR 0003). One that is not signed in there is in
  `blockedModels` of the bundle (R4967). A hop the host cannot reach at dispatch is left out. The
  host names both in `model.fallback_blocked` right after `run.queued`, before it asks a model.
- A `local` connection on the desktop's loopback is reached through the run's SSH forward (L24b
  §5.15 "Providers"); while the link is down its calls fail retryably and the chain moves on.
- Cool-downs (below) are learned on whichever side saw the limit: the host's `model.fallback` with
  reason `usage_limit` or a known `retry-after` updates the desktop's `usage_windows` when mirrored.
  Its `resetsAt` counts only for a model of that run's bundle, for the account whose key was lent,
  and only between now and eight days ahead. Any other time is ignored (R4968). The next bundle
  begins with the first model that has something to give; when none has, it keeps its order and the
  host waits as a local run would (R4969).
- A run that keeps running while the desktop is off (L18 §5.13, L24b §5.26) keeps the chain it was
  dispatched with; credentials expire per L24b §5.10, and a hop whose credential expired is skipped
  like a missing fallback.

**End of chain** (no fallback left, or only skipped ones): `provider.usage_limit` and
`provider.billing` → run `held` with reason `usage-limit` and `hold_until = limitResetAt(...)`
(null when unknown: an API key out of credit, a CLI that reports no window). Besides `hold_until`
passing and a model switch, the hold is released by `runs.resume` from the user (the notice's
"Retry") and by a `providers.test` that moves the run's credential to `ok` (L06 §4.1 row 30a, §4.2
`usage-limit` row), so a null `hold_until` never leaves the run held for good; auth failure → `held` with reason `credentials`; any other trigger → the run
fails with the original code (L06).

For native chat the failing call identifies the affected credential. An authentication failure
sets its status to `error` and records the catalogued code without changing its last test time.
The scheduler checks this state before the next dispatch. A successful explicit test releases
only usage holds whose latest chat attempt used that credential. A background probe or a test of
another credential cannot release them. The kill switch still governs row 30a.

**Returning:** the next run starts on the primary again, except when the primary failed with a
usage limit or `retry-after` whose reset time is known: the primary is skipped until that time
(cool-down, stored in memory and in `usage_windows.resets_at`). Native chat keys this hint by
credential and full model id. The reserved `retry:<modelId>` window has `source = none` and null
usage and peak. A reset more than 32 days away, longer than the window of any plan, counts as
unknown wherever it comes from or is stored (R5756). The hint is private to routing, excluded from the reported windows in §2.7, the usage
view and history. Only future resets hold a call. A zero or expired hint with no other known
reset leaves an unknown deadline, avoiding an immediate redispatch loop. A signed alternative
credential can still serve the model. Row 30a permits the owner to retry a held chat before the
reset without clearing the hint for other runs. For a run held before sending any request,
`providers.test` must match the credential that the run would select.

### 5.10 Retry, backoff and `retry-after`

- Retryable: HTTP 408, 409 (Anthropic "overloaded" variants), 425, 429, 500, 502, 503, 504, 529,
  network reset/refused/DNS-temporary, TLS handshake timeout, first-byte timeout.
- Not retryable: 400, 401, 403, 404, 413, 422, content filter, context overflow, cancel.
- Attempts: 1 + up to 4 retries (range 0–8, setting `providers.maxRetries`).
  Native chat uses the same retry decision as other provider calls. The SDK itself makes exactly
  one attempt and its default error printer is disabled, since vendor errors can contain the
  request. The driver keeps the step id and increments the attempt in L21's idempotency key.
  Every recorded attempt has one `usage.recorded` session event. The step links the final row.
  A stop during backoff cancels the step and sends no new request.
  L06 row 31 parks a native run after three attempts without reaching a provider, or sooner if
  the user set fewer retries. The next attempt waits for a successful reachability probe. Other
  retryable errors and non-chat callers retain the configured retry ceiling.
  For paid knowledge OCR and transcription, the transport tracks possible delivery for the
  individual attempt (R438, ADR 0043). A refused connection before transmission or an explicit
  HTTP rejection follows the normal policy. A lost response after sending the request or an
  unreadable successful response may represent paid work. Keep the original error code, record
  unknown usage when no counts arrived and pause for a new decision under L13 §5.3.1.
- Delay before retry _n_ (1-based): `random(0, min(30 s, 1 s × 2^(n−1)))` (full jitter).
- A server hint overrides the computed delay when present: `retry-after-ms`, `retry-after`
  (seconds or HTTP date), `anthropic-ratelimit-*-reset`, `x-ratelimit-reset-requests|tokens`
  (header names `m2-verify`, with the error bodies that tell §6's `auth_failed`, `billing` and
  rate limits apart).
  The hint is honoured up to 60 s; above 60 s Koda does not sleep in the loop: it triggers §5.9
  with the reset time. Only a retryable failure looks at the hint: a non-retryable one (400, 401,
  context overflow, …) gives up whatever its headers say, so a header never turns it into a
  fallback. `retry-after-ms` and `retry-after` win on any status. The reset headers describe
  rate-limit windows and come on every response, so they count only for a 429 or 529, and only
  the window that is exhausted (its `…-remaining` header is 0); with none named, the soonest
  reset, never the longest of unrelated windows.
- Apply the same model target, credential scope, limits, cancellation and usage accounting to
  text, image, transcription, speech and embedding calls. One-shot prompts can attach in-memory
  audio and images. They never instruct the SDK to retrieve a URL (R312).
- Resolve the selected model again before sending audio or text for embedding. Reject a wrong
  model kind before dispatch. An audio-input chat model can also transcribe a file. Use the
  provider SDK's dedicated audio and embedding operations through the same restricted transport.
  Supply in-memory bytes to transcription, request WAV for speech and use the profile's query or
  document prefix once per embedding. Validate every vector and dimension before caching. Meter
  each dispatched batch separately and leave missing token counts unknown (R314).
- Multipart requests (R308): the provider transport encodes the parts once and takes the
  boundary from the same encoding. Keep the per-connection limiter and key-origin checks.
- Timeouts: time to first byte 90 s (reasoning models can be slow to start); idle between stream
  chunks 120 s; both count as retryable timeouts. The first-byte time (and a caller's abort) runs
  from the start of each request, so it covers the DNS lookup and the proxy tunnel too; a request
  that timed out or was aborted before it was written is never written later.
- Mid-stream failure: the model call is retried from the start (tools run only after a call
  completes, L06, so there is no side effect to repeat); the partial output is discarded from the
  live view with a notice. If the stream breaks after the first generated token, record the call
  as `aborted` with the original error code. Keep any reported usage. Otherwise estimate just
  that attempt and set `estimated = 1` and `estimate_reason = aborted` (L21 §5.8). An explicit
  `error` finish is a terminal provider response with status `error`.
  Before resending, check the budget again and apply any lower output cap. Publish
  `message.blocks_discarded` and a `run.notice.model_retry` message in the same transaction as
  the failed attempt's usage link. Keep the original input estimate and count streamed text and
  reasoning anew. A credential rotation or fallback after a broken stream also discards the
  interrupted attempt. It resets that step's block boundary to the last retained block count, so
  the replacement text belongs only to the next step in history. A final stop reason of error, refusal or length follows L06 §6.3.
- The concurrency limit per connection (`max_in_flight`, default 4 in-flight calls, range 1–32)
  queues calls; a 429 halves it for 60 s (AIMD; further 429s inside those 60 s do not cut again), then it grows by 1 per successful minute.
- Separately, `max_concurrent_runs` (default 4, or 2 when the default credential is `cli`; range
  1–16) bounds the runs L06 admits on the connection; over it L06 holds the run with `task-limit`
  (L00 §5.1).

### 5.11 Usage windows: where each number comes from

L05 supplies a percentage on each rate-limit report. Convert it to a fraction once when writing
the window. A missing or invalid report leaves the previous value alone. On reset, archive the
observed peak and show unknown until the next report. A read of Codex limits starts a short-lived
app server against the selected login. This request never sends a model prompt.

| Credential                       | Windows                                                 | Source of `used` and `resets_at`                                                                                                                     | Plan name                             | Plan price                            |
| -------------------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ------------------------------------- |
| `cli` · `claude-cli`             | `5h`, `week`, model-weekly (`opus-week`…) when reported | `rate_limit_event` messages in the CLI's stream-json output during Koda sessions (`cli-event`)                                                       | user-entered                          | user-entered (bundled list pre-fills) |
| `cli` · `codex`                  | `5h` (primary), `week` (secondary)                      | `account/rateLimits/read` on demand and `account/rateLimits/updated` notifications (`usedPercent`, `windowDurationMins`, `resetsAt`) (`cli-request`) | `account/read` `planType` (`runtime`) | user-entered (bundled list pre-fills) |
| `cli` · `copilot`                | `month` (premium requests)                              | the SDK's quota call if the M6 spike confirms it; else none                                                                                          | user-entered                          | user-entered (bundled list pre-fills) |
| `cli` · `acp` (incl. Grok Build) | none                                                    | ACP has no usage-limit message                                                                                                                       | user-entered                          | user-entered                          |
| `api-key` OpenRouter             | `credits` when the key has a limit with a reset period  | `GET /api/v1/key` (`limit`, `usage`, `limit_reset`; `m2-verify`, with `usage.cost` in responses) every 15 min while connected                        | —                                     | —                                     |
| `api-key` others                 | none                                                    | rate-limit headers are per-minute; they drive §5.10 only and are not shown                                                                           | —                                     | —                                     |
| `local`, `custom`                | none                                                    | —                                                                                                                                                    | —                                     | —                                     |

Rules:

- No source → the window list is empty and the connection reports `usageState: 'unknown'` for
  `cli` credentials (shown as unknown, never as 0%) or `'not-applicable'` for API keys and local.
- Koda never calls vendor usage endpoints with a CLI's token (for example the Claude OAuth usage
  endpoint), because that requires reading the token, which the terms and L05 forbid.
- `cli-event` windows are only refreshed while a session runs; after 15 min without a report the
  window is `stale` and displayed with its age. "Refresh" (`providers.refreshUsage`) only helps
  sources that answer on request (`cli-request`, `provider-api`).
- `used` is clamped to 0–1. Every accepted report emits `usage_window.updated`; L04 has no
  thresholds of its own. The Limits tab rule "Notify me at N%" is evaluated by L21 (§5.11 there) on
  that event; status-bar tones are L22's.
- **Plan price.** `plan_monthly_micro` holds only a price the user typed or confirmed in the
  credential dialog. Choosing a plan from the bundled list (§2.8) pre-fills name and list price; the
  price is stored only when the user saves the dialog with the price field visible ("Monthly price
  you pay"), so `plan_monthly_micro` is never a value Koda guessed. A plan name reported by the
  runtime (`plan_name_source = runtime`) never sets a price. Each change writes `plan_periods`
  (§2.8).

### 5.12 Limits

| Item                                    | Default   | Range                         |
| --------------------------------------- | --------- | ----------------------------- |
| connections                             | —         | ≤ 64                          |
| credentials per connection              | —         | ≤ 8                           |
| models per connection                   | —         | ≤ 2,000 listed, ≤ 200 enabled |
| catalogue refresh                       | 24 h      | 6–168 h                       |
| local discovery interval (page visible) | 60 s      | fixed (R100; no setting)      |
| test timeout                            | 20 s      | 5–60 s                        |
| retries                                 | 4         | 0–8                           |
| in-flight calls per connection          | 4         | 1–32                          |
| concurrent runs per connection          | 4 (CLI 2) | 1–16                          |
| fallback hops per run                   | 2         | fixed                         |
| over a cap                              | —         | `provider.limit_reached`      |
| plan price                              | —         | $0–$10,000 per month          |

## 6. Failure and recovery

| Code                                               | Cause                                                                                                                                                                                                                                                                                                                                                        | Retryable  | User sees                                                                                                                  | Recovery                                                                                 |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------- | -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `provider.auth_failed`                             | 401/403, revoked key                                                                                                                                                                                                                                                                                                                                         | no         | row "Invalid API key", action "Fix"                                                                                        | replace key; credential `error`                                                          |
| `provider.billing`                                 | 402, `insufficient_quota`, credit exhausted                                                                                                                                                                                                                                                                                                                  | no         | "Out of credit at {provider}"                                                                                              | fallback; inbox item                                                                     |
| `provider.usage_limit`                             | subscription window exhausted                                                                                                                                                                                                                                                                                                                                | no         | chat notice with reset time                                                                                                | fallback or `held:usage-limit` until reset                                               |
| `provider.rate_limited`                            | 429                                                                                                                                                                                                                                                                                                                                                          | yes        | nothing until retries exhausted                                                                                            | §5.10, then §5.9                                                                         |
| `provider.overloaded`                              | 529/503                                                                                                                                                                                                                                                                                                                                                      | yes        | same                                                                                                                       | same                                                                                     |
| `provider.timeout`                                 | §5.10 timeouts                                                                                                                                                                                                                                                                                                                                               | yes        | same                                                                                                                       | same                                                                                     |
| `provider.unreachable`                             | DNS, refused, TLS                                                                                                                                                                                                                                                                                                                                            | yes        | "Can't reach {host}"                                                                                                       | retries; local → status `error`                                                          |
| `provider.invalid_url`                             | base URL fails `isValidUrl` or resolves to a non-HTTP scheme                                                                                                                                                                                                                                                                                                 | no         | field error                                                                                                                | —                                                                                        |
| `provider.model_unavailable`                       | 404 model, deprecated: the vendor refused the model during a call                                                                                                                                                                                                                                                                                            | no         | "Model no longer available"                                                                                                | fallback; sync marks `available = 0`                                                     |
| `model.unavailable`                                | Koda refuses a model before any call: the chosen model id is not in the catalogue with `available = 1`, the user has not enabled it (L10 §5.1), or its provider connection is missing or disconnected (a command that selects it: L06 `conversations.update` / `switchModel`, `providers.setDefault`; or a run whose agent's model is in that state, L10 §6) | no         | "Model not available"; the agent card and editor show `modelStatus` (L10 §6)                                               | choose another model or reconnect; a run uses the fallback chain of §5.9 when one is set |
| `provider.context_overflow`                        | prompt too long                                                                                                                                                                                                                                                                                                                                              | no         | —                                                                                                                          | L07 compaction                                                                           |
| `provider.content_filtered`                        | safety block                                                                                                                                                                                                                                                                                                                                                 | no         | the model's refusal block                                                                                                  | none                                                                                     |
| `provider.bad_response`                            | unparsable body, schema mismatch                                                                                                                                                                                                                                                                                                                             | yes (once) | "Unexpected answer from {provider}"                                                                                        | logged with redacted detail                                                              |
| `provider.no_model`                                | nothing connected                                                                                                                                                                                                                                                                                                                                            | no         | onboarding/connect prompt                                                                                                  | —                                                                                        |
| `provider.catalogue_invalid`                       | refresh failed validation                                                                                                                                                                                                                                                                                                                                    | no         | nothing (Settings shows last refresh)                                                                                      | previous snapshot kept                                                                   |
| `provider.local_unreachable`                       | local server down                                                                                                                                                                                                                                                                                                                                            | yes        | row status line "Not running"                                                                                              | rediscovery                                                                              |
| `provider.pull_failed`                             | pull error                                                                                                                                                                                                                                                                                                                                                   | no         | inline error                                                                                                               | retry button                                                                             |
| `provider.insecure_url`                            | public `http://` base URL with a key (§7)                                                                                                                                                                                                                                                                                                                    | no         | field error                                                                                                                | use `https`                                                                              |
| `provider.key_origin_changed`                      | `updateConnection` moving the base URL to another origin while an `api-key` credential is stored (§7)                                                                                                                                                                                                                                                        | no         | field error: remove the key, change the address, enter the key again                                                       | re-enter the key                                                                         |
| `provider.subscription_unsupported`                | `cli` credential for a brand without one (§5.1), such as DeepSeek                                                                                                                                                                                                                                                                                            | no         | subscription option shown with the vendor-terms note `providers.subscription_not_allowed` and the API key path (§5.1, R68) | —                                                                                        |
| `provider.plan_invalid`                            | plan price outside §5.12 or not a number                                                                                                                                                                                                                                                                                                                     | no         | field error                                                                                                                | —                                                                                        |
| `provider.model_not_found`                         | a command or query names a model id that has no `models` row (`providers.profile`, `modelUsage`, `setModelEnabled`)                                                                                                                                                                                                                                          | no         | "Model not found"                                                                                                          | refresh the list                                                                         |
| `provider.limit_reached`                           | a §5.12 cap (connections, credentials per connection, enabled models); `params.limit` names it (R99)                                                                                                                                                                                                                                                         | no         | dialog error naming the limit                                                                                              | remove one first                                                                         |
| `runtime.not_installed`, `provider.cli_signed_out` | see L05 §6                                                                                                                                                                                                                                                                                                                                                   | no         | L05                                                                                                                        | L05                                                                                      |

`provider.model_unavailable` is the vendor's answer to a call (a §5.9 fallback trigger);
`model.unavailable` is Koda's own check against the catalogue and connections before any call. They
are distinct conditions with distinct codes.

Command validation errors (not retryable, shown as field or dialog errors): `provider.name_taken`,
`provider.label_taken`, `provider.not_found`, `provider.not_removable`, `provider.in_use`,
`provider.override_invalid`, `provider.not_local`. This document is the catalogue entry for every
`provider.*` code (R17).

A fallback hop skipped for lack of `allowCrossing` (§5.9) is not an error: the chat notice
`model.fallback_blocked { to, reason: 'crossing' }` (L06 renders it) says which fallback was not used
and why, with a link to the setting.

Crash during model sync leaves the projection partially updated; sync runs in one transaction per
connection, so it is all or nothing. Crash during catalogue refresh: the new snapshot is inserted
with `active = 0` and flipped in one transaction after validation.

## 7. Security

- Keys enter only through the Secure Form (L03) and live in the vault; RPC carries `secretFormId`
  in and `masked` out. "Reveal" is L03 (local desktop only). `standInKey()` is removed from the
  desktop build.
- Keys are attached by the Core to outbound requests only for the connection's own origin
  (base URL scheme, host and port), resolved from the vault per request inside provider-net's
  funnel. The origin is also bound in the vault: `addCredential` writes the secret's
  `allowed_origins` (L03 §5.4) with that origin in the transaction that claims the Secure Form, so
  `resolve(ref, { targetOrigin })` refuses any other target (`secret.origin_mismatch`, audited)
  even if the stored base URL changed behind the commands. `updateConnection` to a base URL on
  another origin while an `api-key` credential exists fails `provider.key_origin_changed`: the
  user removes the key and enters it again for the new address; nothing re-binds a key silently.
  Keys saved before the binding existed (`allowed_origins = NULL`) are bound once, when the
  providers module starts, to the origin their connection sends them to then (`bindUnbound`,
  L03 §3.1); a SQL migration cannot do it, because the origin of a seeded row comes from the
  brand's default URL in code (and the test build's fake server), not from stored data. A key
  already bound is never re-bound. The AI SDK factories hold a placeholder key that the funnel replaces on the wire, and
  every auth header an SDK sets is stripped first. Redirects are handled manually: same-origin
  ones are followed (at most 3; none for the catalogue), a redirect to another origin is **not
  followed at all** and fails `provider.bad_response`, with or without a key (M2: narrower than
  "follow without the auth header", so a key-less hop cannot leak the request body either).
- Custom and local base URLs are user input: the private-address rule of L03 §5.11 does not apply
  to them (the user chose the host, L03 §5.11 "Hosts the user explicitly configured"), so a LAN
  Ollama works. Still always applied (R100, mirroring L03 §5.11's "never exempt" list): scheme
  `http(s)`; `http` only for loopback, RFC 1918, `.local` and Tailscale (`100.64.0.0/10`) hosts, a
  public `http` URL with a key being refused with `provider.insecure_url` because the key would
  travel in clear text; **never** link-local (`169.254.0.0/16`, `fe80::/10`), the cloud metadata
  addresses or `0.0.0.0/8`, including in IPv4-mapped or NAT64 form; no userinfo in the URL; the
  socket is pinned to the checked address, so DNS rebinding cannot change it between check and
  connect. An IPv6 form that embeds an IPv4 address through a translator (NAT64, 6to4, Teredo,
  IPv4-compatible) uses the embedded address only to refuse: it never counts as loopback or
  private, so a key never goes over `http` to it and discovery never probes it (only IPv4-mapped
  `::ffff:a.b.c.d`, the machine's own IPv4 stack, is classified as its IPv4 address). IPv6 ULA
  (`fc00::/7`) counts as private like RFC 1918. There is one implementation of this policy,
  provider-net's: the connection commands check a URL with it before storing it, so a stored URL
  is always one provider-net will call, and the same rules run again at send time.
- Egress allow-list: provider calls reach only the compiled hosts of `providers/brands.ts` (each
  brand's API host and `models.dev`), the hosts of user-configured base URLs, and the loopback
  discovery targets; any other host is refused before DNS. A compiled host must resolve to global
  addresses only (a vendor name answering with a LAN or loopback address is refused), discovery
  targets to loopback only. A refused host, a blocked address and a bad base URL all fail
  `provider.invalid_url` (the catalogue has no separate egress code; M2).
- The AI SDK can download files outside the provider transport. Streaming and one-shot calls
  (including titles and connection tests) refuse every SDK download request with
  `provider.invalid_url` before fetching the URL (R115). Inline bytes remain valid. A refused
  prompt URL costs no model call. A URL in a generated file or reasoning file proves the model
  answered, so missing usage is estimated under L21 §5.8 even before the first streamed token.
- Corporate proxies (R100): `HTTPS_PROXY` and `NO_PROXY` are honoured with L03 §5.11's method (the
  target is resolved and checked first, then reached by a `CONNECT` tunnel to the checked IP
  literal). TLS runs inside that tunnel, end to end with the vendor, and its certificate is checked
  against the vendor's host name; the request is written only to that TLS socket (never to a
  second, direct connection), and a tunnel or handshake failure fails the call
  `provider.unreachable`. A proxy Koda cannot use (not an `http://` URL, or not a URL at all)
  fails `https` calls `provider.unreachable` (detail `unsupported proxy`); they never go direct.
- Catalogue and price data are untrusted input: Zod-validated, size-capped, numbers bounded
  (prices ≤ $10,000/MTok, context ≤ 100M); profile text (`description`) is rendered as plain text.
- Provider error bodies pass the secret redactor before storage (L03). Only the first 64 KiB of a
  non-2xx body is read, classified and redacted; the rest is dropped unread, and `detail` keeps 2 KiB.
- Model sync never enables a model automatically after the first connect, so a remote catalogue
  change cannot route agents to a new model.
- Billing and privacy boundary: no automatic path moves a conversation to a billed credential or to
  another provider without a consent the user set at the desktop (`rotate_on_limit`,
  `allowCrossing`, §5.2, §5.9; an explicit `fast` or `title` role model for one-shot calls, §5.8).
  These are `local-only`; a device's change of the `chat`/`coding` default, or of an agent's model
  or credential, that would be a crossing hop waits for a `remote_call` approval answered at the
  desktop (§3, L10 §3.2). A consent covers the model it was given for: a device re-pointing a
  consented agent fallback across a crossing boundary is `local-only` like granting the consent. So a paired device cannot widen where conversations go or what is billed
  on its own.
- Prices are bounded above here; the lower bound is applied where the caps are: a price of 0 on a
  source other than `local` counts as unpriced for L09 §5.13's token cap, so a model priced at zero
  (a free model, or a wrong refresh) never escapes both run caps.

## 8. Performance

- `providers.list` and `providers.models` read the `models` projection with prepared statements;
  budget p95 ≤ 15 ms for 2,000 models on the reference machine (L27).
- Catalogue parse and merge run in a worker thread (L02); the Core thread only swaps a pointer.
  M2 parses on the Core thread: the bundle has no worker entry yet (a build-config change), and
  the snapshot is about 30 KB gzipped, so a parse stays well under the event-loop budget. The
  worker comes with the build entry; the module's interface does not change.
- Discovery probes run in parallel with an 800 ms timeout and never block startup.
- Usage-window updates are coalesced to one `providers` change per second.

## 9. UI mapping

"Test connection" checks the selected CLI login through the runtime probe.
Only present a latency for a key or server test that returned one. To make
a CLI login the default or enable rotation, require a matching signed-in
account on an enabled, supported local installation. Keep an existing but
unavailable choice visible. Credential changes require the local client.

The agent editor pins a credential by ID only when it belongs to the model's
provider and matches its runtime. Changing the model clears the pin.
A change to the primary account or fallback clears crossing consent.

A connection's selected sign-in tab is local UI state. Changing the default
credential is a separate provider command. CLI accounts use the installation's
credential ID, label and verified status. A probe may add an account or plan
name. The desktop profile email never identifies a subscription. Show the
duplicate system-login warning only on an explicit positive match.

"Where do I find my key?" is a link to the page where the vendor makes keys (`lib/key-pages.ts`). It is
there only for a brand that has one.

**View assembly** (`providers.list` → `Provider`):

| `Provider` field                 | Source                                                                                               |
| -------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `id`, `brand`, `name`, `baseUrl` | connection                                                                                           |
| `description`                    | i18n key by brand (`providers:providerDescriptions.<brand>`); custom: base URL host                  |
| `status`                         | §4.2                                                                                                 |
| `auth`                           | default credential kind: `api-key`/`none` → `'api-key'`, `cli` → `'subscription'`, local → `'local'` |
| `maskedKey`                      | default credential `masked`                                                                          |
| `plan`                           | default `cli` credential `plan_name`; its price only from `plan_monthly_micro` (null = unknown)      |
| `usage`                          | `usage_windows` of the default `cli` credential (or the OpenRouter `credits` window)                 |
| `models`                         | `models` rows of the connection                                                                      |

`Model` view: `id`, `providerId`, `name`, `slug`, `enabled` from the row; `contextWindow` from the
profile; `inputPricePerMTok`/`outputPricePerMTok` = base tier of the current rule ÷ 1e6 (USD), `0`
for local, and `null` when unknown (§9.1); `capabilities`: `vision` ⇐ `image ∈ input`, `tools`,
`reasoning` ⇐ `efforts.length > 0`, `audio` ⇐ audio in input or output, `code` ⇐ `profile.code`,
`fast` ⇐ `tier = fast`; `tier`, `description` from the profile.

**UI changes required:**

1. `ReasoningEffort` becomes the ladder of §5.6; `useEffortLabels` adds `none`, `minimal`, `xhigh`
   and `ultra` (en, pt-BR), and `agents:model.efforts.<level>.description` adds the four.
2. `EffortSlider` takes `levels: readonly ReasoningEffort[]` (from `profile.efforts`); steps and
   keyboard use that list; the drawing of the maximum (R5785) is there at the last level of the model only, and there is none for one level. With `levels = []`, or while they are unknown, the slider
   and `EffortPill` are not rendered and the composer shows "No reasoning control". No screen has
   a list of levels of its own; `EFFORT_LADDER` in `design-system/primitives/effort-levels.ts` is
   the canonical order, used only for rounding display.
3. `EffortControl`, composer `ModelPicker`, `HomeSettingsTab`, `DefaultsSection` and automations
   `AdvancedFields` pass the selected model's levels and call `providers.resolveEffort` on model
   change (toast on adjustment).
4. `ModelSelect` keeps unavailable or disabled selections visible, names the executor of CLI
   models when reported and shows "Price unknown" when prices are null.
5. Connection: the auth segmented control (Subscription / API key) shows for brands where
   `supportsSubscription(brand)`. A provider that is not connected shows "Use your subscription" first: the
   vendor's program, what was found on this computer and one button for the next step (L05 §9, R5917), and then "Or
   use an API key". A connected one with a key and no login shows the same row under "Subscription", so nobody has
   to visit Labs first. The web and desktop controls both use the offered procedures.
   Keep existing CLI accounts accessible to manage sign-in or remove a login. A CLI-only brand
   offers no key form. The API key field keeps **Reveal** and calls
   `secrets.reveal` for the credential's vault entry (`secrets.list({ ownerKind: 'provider',
ownerId: credentialId })`), the Core asks main for the native confirm (L03 §5.3), and the value
   is shown in the field only, for 30 s at most, never in a store, the query cache or a log. It is
   offered only where the principal is `local-desktop` (the desktop app; the web mock reveals its
   fixture key), never on a device. A **Credentials** list (label, masked key or account, status,
   default radio, "Use when at limit" switch) shows under the key field when there is more than
   one credential; "Add key" / "Add account". A `disconnected` row whose default credential is
   `untested` (its key was tested at another address before a base-URL move, §4.1) keeps the
   connection with "Test connection"; only a row with no credential to test shows the
   connect explainer.
6. `simulateConnectionTest` → `providers.test`; `standInKey` removed; "Detected N models" and "Pull
   a model" call `providers.discoverLocal` / `providers.pullModel`.
7. The roles on the Models tab: `fallback` and `defaultEffort` move from `useProviders` local state to
   `ModelDefaults`; `pickFallback` remains only as the initial suggestion when `fallback.modelId`
   is null. Next to the fallback picker (and the agent Model section's), the switch "May be billed,
   and may send this conversation to {provider}" (`allowCrossing`, default off) is shown whenever
   the chosen fallback would be a crossing hop for any connected primary (§5.9). The `fast` and
   `title` pickers list only models that qualify for one-shot calls; when none exists they read
   "None — titles use the first message" / "None — consolidation is off". A `fast` or `title`
   model the user picks shows its provider sentence (`providers.role_consent.*`, §5.8); the pickers
   are disabled on devices. Removing the default credential while others remain shows "Choose a
   default credential" on the connection (§5.2).
8. Usage card and Limits: a `cli` connection with `usageState: 'unknown'` shows "This CLI doesn't
   report usage limits" instead of meters; `stale` windows show "as of {time}".
9. Models drawer: "Facts and price" → "Change" writes `providers.setModelOverride` for the context
   window, the longest reply, what the model reads (images, PDF, audio), tools, structured output
   and the reasoning levels, and `providers.setPriceOverride` for input, output and input read from
   the cache, per million tokens. Each field shows its source. What the form does not offer keeps
   its value. "Use the published facts" and "Use the published price" take the person's values back.
   A model that the catalogue does not list says so and cannot be changed, a local model has no
   price, and a phone does not show the section (both commands are local-only). "Used by" lists `providers.modelUsage({ modelId })` (agents as primary or
   fallback, and default roles).
10. Mock data: API-key providers (`openai`, `xai` in `mocks/providers.ts`) lose their usage windows,
    since API keys report none (§5.11).
11. Credential dialog (`cli`): plan picker pre-fills name and price from the bundled list; the
    price field is labelled "Monthly price you pay" and may be cleared (unknown). Nothing shows a
    plan price the user has not saved.
12. The first start offers subscriptions as L26 §4 and L05 §9 say.

### 9.1 Contract and view type changes (R18; applied by the coordinator at M2)

1. `ProviderBrand` (`domain/platform.ts`): add `copilot`, `kimi`, `minimax`, `qwen`, `opencode` and `acp` (custom ACP
   agent connection);
   `fake` exists only in the test build's schema (L28).
2. `ReasoningEffort` (`domain/agent.ts`): the contract's `EffortLevel`.
3. `Model` view: `inputPricePerMTok` and `outputPricePerMTok` become `number | null`; add
   `efforts: ReasoningEffort[]`, `available: boolean`, `profileSource`, `kind`.
4. `Provider` view: add `credentials: { id; kind; label; masked?; status; isDefault;
rotateOnLimit; plan?: { name; monthlyUsd: number | null; nameSource: 'runtime' | 'user' } }[]`,
   `usageState: 'reported' | 'unknown' | 'stale' | 'not-applicable'`, `maxConcurrentRuns`. Added at
   the M2 freeze (R99): `enabled`, `removable` and `maxInFlight` on the connection (the page hides
   Remove on seeded rows and edits the limits in the card "At the same time", R5639), and `lastError?` (a catalogued code), `lastTestedAt?`
   and `latencyMs?` on each credential; a locked vault or a missing secret shows as `status:
'error'` with `lastError` `vault.locked` / `secret.not_found`, derived without writing the row.
5. `UsageWindow`: `used: number | null`, `resetsInSeconds: number | null`, add `observedAt?:
ISODate` and `stale: boolean`.
6. `ModelDefaults`: add `fallback: { modelId: ID | null; enabled: boolean; allowCrossing: boolean }`
   and `effort`; `fast` and `title` become `ID | null`, and so do `chat` and `coding` until a
   connection is first connected (R99).
7. `ModelProfile` contract type as in §2.6.
8. The renderer reads and writes providers with the queries, commands and streams of §3.

## 10. Acceptance criteria

"A fake HTTP server" and "a fake Ollama" below are L28 §5.3's fake provider HTTP fixture.

1. Saving a key through the Secure Form stores a `sec_` and the `providers.list` view contains only
   `maskedKey`; a scan of RPC traffic in the test finds no key bytes.
2. `providers.test` against a fake HTTP server returning 401 yields `{ ok: false, error.code:
'provider.auth_failed' }` and the credential becomes `error`; returning 200 yields `ok` with
   `latencyMs > 0` and the model count.
3. A transient 503 on an `ok` credential does not change its status.
4. Model sync with a fixture listing 3 known and 1 unknown slug creates 3 `catalogue` profiles and 1
   `inferred` profile with `efforts = []` and price `null`; a second identical sync emits no change.
5. A slug removed from the listing keeps its row with `available = 0` while an agent references it.
6. `resolveEffort('max', ['low','medium','high'])` = `high` adjusted; `('minimal', ['none','low'])`
   = `low`; `('medium', [])` = `null`; `('xhigh', ['high','max'])` = `high` (tie goes lower);
   `('max', ['low','ultra'])` = `low`; `('ultra', ['low','max'])` = `max`.
7. Switching an agent's model in the editor to one without `max` saves the rounded level and returns
   `adjusted: true`.
8. A run whose fallback model lacks the stored effort uses the rounded level, records it on the
   step, appends exactly one `model.effort_adjusted` notice, and leaves `agent.effort` unchanged.
9. Native mapping: for each family row in §5.6 a fake provider asserts the exact `providerOptions`
   payload sent for every level in the model's list. Each model in the table of the models on sale
   has the levels of that table, through the API and through its program, with the bundled catalogue.
10. Retry: with a fake returning 429 + `retry-after: 2` then 200, the call succeeds after ≥ 2 s
    (fake clock) with 2 attempts; with `retry-after: 120`, no sleep occurs and fallback triggers.
11. Backoff delays for attempts 1–4 are within `[0, 1s]`, `[0, 2s]`, `[0, 4s]`, `[0, 8s]` with a
    seeded random.
12. Fallback chain (all fallbacks on the primary's connection, or with `allowCrossing`): primary
    returns `usage_limit` → agent fallback used, `model.fallback` event appended; both failing →
    workspace fallback; three failing → run held with reason `usage-limit`; never more than 2 hops.
13. After a usage-limit fallback with known reset R, the next run before R starts on the fallback;
    after R it starts on the primary.
14. Credential rotation uses an `api-key` credential only if `rotate_on_limit = 1`.
15. Catalogue refresh with an invalid body keeps the active snapshot and records the failure;
    with a changed price it inserts `price_rules` version n+1 and older ledger rows keep version n.
16. Merge order: a user override beats a runtime-reported value, which beats the catalogue.
17. Local discovery with a fake Ollama on loopback reports it within 800 ms; nothing listens → empty
    result, no connection created.
18. `pullModel` relays progress and triggers a sync on success.
19. Codex `account/rateLimits/updated` fixture updates `usage_windows` (`used`, `resets_at`,
    `source = cli-request`); a claude `rate_limit_event` fixture does the same with `cli-event`.
20. A `cli` credential with no report has `usage = []` and `usageState = 'unknown'`; no code path
    writes `used = 0` unless a source reported 0 (a static check finds no other assignment of 0 to
    `used`).
21. A `cli-event` window without reports for 15 min becomes `stale`. With reports 0.3, 0.7, 0.5 in
    one period, when `resets_at` passes (fake clock) a `usage_window_history` row is written with
    `peak_used = 0.7`, and the window then has `used = null`, `resets_at = null` and is `unknown`;
    the same holds when the reset passes while `stale`, and at boot after the reset time passed while
    the Core was down.
22. Removing a connection used by the chat default re-resolves `defaults.chat` by §5.8 and creates
    the inbox item.
23. A public `http://` custom base URL with a key is refused with `provider.insecure_url`;
    `http://192.168.1.5:1234` is accepted.
24. A redirect from the provider to another host is not followed with the key attached.
25. `providers.addCredential` with kind `cli` for a brand without a program of its vendor, such as `deepseek`, is
    refused with `provider.subscription_unsupported`. For Google it starts the Antigravity CLI and nothing else.
26. Crossing hops: a run on a `cli` credential hits `usage_limit`; its fallback is on an `api-key`
    connection with `allowCrossing = false` → no call is made to the fallback, a
    `model.fallback_blocked` notice is appended, and the run is held `usage-limit` with
    `hold_until` = the window's reset; with `allowCrossing = true` the hop happens. The same
    fixture with a local Ollama primary and a cloud fallback behaves the same. An unattended
    (schedule-initiated) run follows the same outcome in both cases.
27. Auth failure at the end of the chain holds the run with `credentials`; a timeout at the end of
    the chain fails it with `provider.timeout`.
28. Role resolution: with only a `cli` credential whose runtime lacks `oneShot`, `resolveRole('title')`
    and `resolveRole('fast')` return `null`, no model call is made for a new conversation's title
    (the title is the first 60 characters of the first message), and consolidation is skipped; with
    a native model connected, that model is used.
29. Plan price: selecting a bundled plan and cancelling the dialog stores no price; saving stores
    the confirmed price and opens a `plan_periods` row; changing the price closes it and opens a
    new one; removing the credential closes the open row and the row remains readable by L21.
    A runtime-reported plan name leaves `plan_monthly_micro` null.
30. `providers.modelUsage` lists an agent using the model as primary and one using it as fallback,
    and the default roles pointing to it.
31. A catalogue refresh moves `sync_jobs` row `catalogue:models.dev` through `running` → `idle`
    (success) and `running` → `failing` with `network_error = 1` when the fake host refuses.
32. `concurrency(connectionId)` returns `maxConcurrentRuns = 2` for a connection whose default
    credential is `cli` and 4 otherwise, unless set.
33. No `usage_window.threshold_crossed` event exists; `usage_window.updated` is emitted once per
    accepted report (coalesced into one `providers` change per second).
34. Reachable models (R57): for a run on a local Ollama model, a model of the same connection is
    reachable, an `api-key` cloud model is not, and the agent's cloud fallback is reachable only
    while its `allowCrossing` is on; `delegate { model }` follows the same answer (L19 AC 24).
35. Host fallback (R70 (1)): a bundle built for an agent with a cloud primary and a fallback on
    another connection includes the fallback only while `allowCrossing` is on; on the host, a
    `usage_limit` on the primary moves the run to the fallback with that hop's credential, the
    mirrored `model.fallback` sets the desktop's cool-down, and the next dispatched run's bundle
    starts on the fallback until the reset.
36. A host whose CLI runtime is not signed in gets a bundle without the `cli` hop and the run's first
    mirrored event is `model.fallback_blocked` naming it.
37. Only the first connect enables models (§5.4 step 4, §7): a later sync or catalogue refresh that
    lists a new flagship model on a connected connection adds its row with `enabled = 0`.
38. One-shot boundary (§5.8): a session of an agent on a local Ollama model, with `defaults.chat` an
    OpenAI model and `title`/`fast` unset — the session's auto title, a runtime-switch handoff
    summary and the agent's memory consolidation make no call to the OpenAI fake (fake provider
    capture); each uses the Ollama model (it qualifies for one-shot) or the degraded rule. With
    `title` set explicitly to the OpenAI model at `local-desktop`, the title call goes to OpenAI.
    `providers.setDefault({ role: 'title' })` from a `device:` principal returns `rpc.forbidden`.
    Then removing the OpenAI connection leaves `defaults.title` `null` (not the new `chat` model)
    and emits `provider.defaults_changed { role: 'title', toModelId: null }`; the next auto title of
    the Ollama session uses the Ollama model and the fake of every other connected provider records
    no call.
39. Held with unknown reset (§5.9): a run whose `api-key` credential returns `provider.billing` with
    no fallback is held `usage-limit` with `hold_until = null`; `runs.resume` releases it to
    `queued`, and, in a second run, a `providers.test` that returns the credential to `ok` releases
    it without user action on the run.
40. Credential removal (§5.2): `providers.removeCredential` of a credential an agent pins returns
    `provider.in_use` listing the agent and changes nothing; with `force: true` it succeeds, the
    agent's `credential_id` is null and `unpinnedAgents` lists it. Removing the default credential
    of a connection that keeps another credential leaves `default_credential_id` null, the
    connection `error` with "Choose a default credential", and a new run of an unpinned agent held
    `credentials` until `setDefaultCredential`. Selecting the removed credential returns
    `provider.not_found` without promoting any other credential. Selecting a tested, connected
    replacement updates the default returned by `providers.list` on both transports.
41. Device changes (§7): from a `device:` principal, `providers.setDefault({ role: 'chat' })` to a
    model of another connection, and `agents.update` moving an agent from a `cli` credential to an
    `api-key` credential, each wait for a `remote_call` approval and write nothing when it is denied;
    a change within the same connection and billing source applies at once.
42. Mid-stream failure (§5.10): a fake stream that fails after 3 chunks and then succeeds is
    retried from the start, the live view drops the partial output with a notice, and the ledger
    holds exactly one row for the aborted call with `estimated = 1` besides the successful call's
    row. A 429 on a connection with `max_in_flight = 4` lowers it to 2 for 60 s (fake clock), then
    it grows by 1 per successful minute.
43. OpenRouter `credits` window (§5.11): a fake `GET /api/v1/key` answering `limit`, `usage` and
    `limit_reset` creates one `credits` window with `used = usage / limit` and `source =
provider-api`, polled every 15 min while connected; a key without a limit or without a reset
    period yields no window and
    `usageState = 'not-applicable'`.
44. Reachability port (§3, §5.9): for an agent on a local Ollama model with no fallback,
    `isReachable(ollamaModel, openAiModel, agentId)` is `false`; with the agent's fallback set to
    that OpenAI model and `allowCrossing` on it is `true`; a model of the same connection is always
    `true`. The compaction of a session on that Ollama model calls only that model (§5.8).
45. Subscription first (§9 item 5, R5917): the page of a provider with a program and a key shows the program first, with
    "Not on this computer yet", "Needs an update", "Installed" or "Signed in", and one button for what is missing. The
    button installs, looks again, shows the disclosure, and only then signs in. A brand with only a program asks for no
    key, and a brand without one offers no subscription.

## 11. Open contract additions

Everything below is in the code since the freeze of M11 (checked name by name on 31 December 2026). The
list stays as the record of where each part came from. What could not be verified against a vendor or a
real machine is in `docs/testing/verify-log.md`. A new request goes here until its owner has taken it.

Every request made of this document is applied: R1, R22, L05 (`oneShot`, the `runtimes.list` fields,
`provider_credentials.host_id` and the per-machine system-login index, §2.2), L06, L07, L08, L10
(`fallback_allow_crossing`, L10 §2), L11, L14, L18 (catalogue rows, L18 §2.6), L23, L24b (R70 (1),
§5.9 "Host runs"; the bundle mechanics stay in L24b §5.15), L25 (L25 §5.2) and L26 (L26 §5.1 holds
`providers.testTimeoutSeconds`), and `providers.cancelPull { jobId }` (§3, §5.7; closing M2).
Nothing is open.

### Contracts (coordinator, at the owning milestone)

- The contract and view type changes of §9.1 (R18, M2) and the error codes of §6 (R17).
- Review 06 (agents-data #4, #7, #8, #9): `providers.removeCredential` input `force?` and output
  `unpinnedAgents`, error `provider.in_use`; `accessFor` on `providers.setDefault` (§3); internal
  port `resolveRole(role, { forModelId? })`; internal port `isReachable(fromModelId, toModelId, agentId)` (§3, the §5.9 rule as one call for L14 and L19); message keys `providers.role_consent.title` ("Titles
  and summaries of every conversation are sent to {provider}") and `providers.role_consent.fast`
  ("Every agent's memory is consolidated by {provider}") and "Choose a default credential"
  (`providers.choose_default_credential`) in both languages.
