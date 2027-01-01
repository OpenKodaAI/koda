# M2 "Providers": work breakdown

Input for the coordinator and the implementer team. Sources: `docs/plan/logic-phase.pt-BR.md` §5
(M2 row: "models.dev catalogue with versioned price rules; real connection and test; per-model
capability and effort profiles; usage ledger with `purpose` and `estimated`; real onboarding" —
key points "effort UI adapted; BYOK works on its own") and §11; L04 in full; the M2 parts of L21,
L26, L03, L10, L28 and L30; `RECONCILIATION.md` R97 and R98; ADR 0002 items 4–5 and ADR 0003. "§"
refers to the L-doc named in the same row. An AC is "M2" only if everything it needs exists in M2
or can be faked through a port. ACs that need runs (M3), CLI runtimes (M6), reports (M8) or hosts
(M10) are deferred (§5.2) and never pulled forward. The team rules of `docs/plan/m1-team-brief.md`
apply unchanged (worktree per package, frozen files, AC-named tests, report format).

Vendor facts that cannot be checked offline are tagged **`m2-verify`** (L28 §1 verification
markers). Each one needs a `docs/testing/verify-log.md` entry before M2 closes (§5.1).

## 1. What exists today (from the code)

Read on the working tree after the M1 merges (HEAD `5dce762`). Another agent is still finishing M1;
small changes may land under this plan. Re-check the counts marked † at freeze time.

- **Contracts** (`src/contracts/`, `CONTRACT_VERSION = '0.2.0'`).
  - `entities/common.ts`: `EFFORT_LEVELS` is already the 7-level ladder
    (`none minimal low medium high xhigh max`), `EffortLevelSchema`. But `views/agent.ts:59`
    `ReasoningEffort` is still `'low' | 'medium' | 'high' | 'max'`. The renderer casts between the
    two (`services/views/agents.ts:66`).
  - `entities/conversation.ts`: `ModelIdSchema` (`<prv_id>:<slug>`, split at the first colon).
  - `entities/agent-parts.ts`: `ModelRefSchema` (plain string ≤ 128), `ModelStatusSchema`
    (`ok | missing | provider-disconnected | unknown`).
  - `rpc/agents-access.ts`: `AgentAccessRow.modelChangeCrosses`. `agents.update`'s `accessFor`
    reads it.
  - `ids.ts`: `prv crd prr acp use bud rul` are present. M2 needs no new prefix.
  - `topics.ts`: the `providers` and `usage` collections exist; `M1_TOPIC_COLLECTIONS` omits them.
  - `errors.ts`: `model.unavailable` and `agent.no_model` only. **No `provider.*` code exists.** The
    brief's premise that `provider.model_unavailable` exists is false; every §6 code is added at
    the freeze (§2.3).
  - `settings/engine.ts`: `providers.maxRetries`, `providers.testTimeoutSeconds`,
    `catalogue.refreshHours`, `catalogue.networkRefresh`, `usage.retentionDays`, the
    `runtimes.*` flags; `settings/general.ts`: `timezone`. **No setting holds `ModelDefaults`
    (`chat`, `coding`, `fast`, `title`, fallback, effort).** The brief's premise of settings keys
    for `fast`/`title` was checked and is false. L04 never says where defaults are stored (§6 Q1).
  - `entities/vault.ts`: secret owner kind `provider` and Secure Form target kind
    `provider-credential` exist.
  - `events.ts`: no `provider.*`, `catalogue.*`, `price_rule.*`, `usage_window.*` or `usage.*`
    entries.
  - `views/platform.ts`: the UI-phase `ProviderBrand` (no `copilot`/`acp`), `UsageWindow`
    (`used: number`), `Model` (prices `number`), `Provider` (single `maskedKey`, `plan?: string`),
    `ModelDefaults` (`fast`/`title` non-null, no fallback, no effort). None of L04 §9.1 is applied.
  - `rpc/`: no `providers` namespace.
- **Core** (`src/core/`): modules `agents api db engine host inbox kernel search secrets settings
storage`.
  - `agents/ports.ts:170` `ModelCatalog { status, isModelAvailable?, defaultChat }`;
    `agents/defaults.ts:30` `unknownModels` (status `unknown`, no check, no default);
    `api/compose/agents.ts:60` wires `catalog: unknownModels, // M2`.
  - `agents/update.ts:36` `changesModel`: every change of provider, model or credential counts
    as crossing (L10 AC 31 fail-closed).
  - `engine/conversations/update.ts:35`: writes `model_id`, `provider_connection_id` and
    `effort` with no availability check. `rpc/conversations.ts:83` says `model.unavailable` is
    "thrown once L04 exists, M2".
  - `secrets/ports.ts`: `SecretStore.resolve(ref, { agentId?, targetOrigin? })`, `claimForm(tx,
formId, owner)`, `peekForm(formId)`, `deleteOwned(tx, kind, id, principal)`; the redactor has
    `redact`, `redactValue`, `stream`, `prime`, `release`. **The L03 §5.11 SSRF guard
    (`net.guardedFetch`) is not built** (deferred from M1). No Core code calls `fetch`,
    `node:http` (except the dev-attach server) or `node:https`.
  - `storage/ports.ts`: `Jobs`, `JobRunner.register(kind, handler)`, recurring jobs
    (`storage/schedule.ts`).
  - `api/access.ts:30`: `remote-with-approval` throws `rpc.forbidden` (`approval`) until L09
    approvals exist (M3). `api/compose/access.ts` `accessLoaders({...})` dispatches per path.
  - `kernel/event-bus.ts`: typed bus for kernel events only. There is no domain bus (M1 owed, P4).
  - `kernel/clock.ts`: `Clock { now, setTimer }`; `FakeClock`.
- **Migrations** (`src/core/db/migrations/`): 10, head `20261214000800_search_trigram_fold`. In
  `agents`, `provider_id`, `model_id`, `fallback_provider_id`, `fallback_model_id`,
  `fallback_allow_crossing` and `credential_id` are plain columns without foreign keys
  (`20261214000400_agents_init.ts:17`), and so are `conversations.model_id` and
  `provider_connection_id`. M2 adds no FK to them.
- **Renderer** (`src/renderer/src/`).
  - `features/providers/` (28 components, `store.ts` 222 lines): loads
    `services.providers.list/defaults` plus `loadAgentViews()`. `saveKey` keeps the key in the
    store. `lib/connection.ts` has `simulateConnectionTest` and `standInKey`. `lib/catalog.ts`
    has the brand base URLs and `supportsSubscription` (anthropic, openai). `fallback` and
    `defaultEffort` are local state (`pickFallback`).
  - `features/onboarding/`: `KeyStatus = 'idle' | 'testing' | 'ok' | 'invalid'`; the reducer
    simulates the test (`isKeyValid`); `use-vault-gate.ts` implements the vault branch (M1).
  - Effort UI: `design-system/primitives/{EffortSlider,EffortPill,ModelSelect,effort-levels}.ts(x)`
    (`effortLevels` = 4 levels); `shared/models/use-effort-labels.ts`; consumers
    `features/agents/common/{EffortControl,ModelPicker,AgentEffortPill}.tsx`,
    `features/agents/sections/ModelSection.tsx`, `features/agents/home/HomeSettingsTab.tsx`,
    `features/chat/components/composer/ModelPicker.tsx`,
    `features/automations/components/AdvancedFields.tsx`, `features/providers/components/DefaultsSection.tsx`.
  - `services.providers.{list,models,defaults}` (legacy adapter, L30 §5.3 row "M2") is read by
    `useProviders` and by about 18 files outside the feature (agents create/editor/grid/gallery,
    statusbar, settings `ProvidersSection`, home, reports filters, search, chat page, gallery).
    Ratchet `services/use-resource.ratchet.json` = **71**†.
  - Mock Core (`services/mock-core/`): no `providers.*`, `secrets.createForm`,
    `secrets.submitRequested` or `secrets.cancelRequested` handlers. `mocks/providers.ts` uses slug
    ids (`'anthropic'`, `'claude-opus-5-5'`); `mock-core/seed.ts:101` stores agents' `modelId` as
    a bare slug; `legacy/fixture-ids.ts` already maps `prv` fixture ids.
- **Tests**: `test/contract/{m1-shapes,behaviour,harness,renderer-meta}.contract.ts`, `seed.ts`
  (`?seed=empty` on the mock, fresh data dir on the real leg). There is **no** deterministic fake
  model, no "Fake provider HTTP" fixture, no egress guard, no `KODA_TEST_HOOKS` constant and no
  `test:smoke` script (L28 §5.2, §5.3, §5.8).
- **Tooling**: `package.json` has no `ai` or `@ai-sdk/*` package and no `resources/` folder.
  Scripts `test:contract`, `test:contract:real`, `dev:core` exist.
- **Docs**: no `m2-verify` marker exists anywhere; L28 §1 lists `m5/m6/m8/m10-verify` only.

## 2. Coordinator step: contract freeze for M2

Lands in one or a few coordinator commits **before** any implementer starts; afterwards it is
frozen (AGENTS.md rule 2). Bump `CONTRACT_VERSION` to **`0.3.0`** (new pre-1.0 minor).

### 2.1 Entity schemas, views and shared tables (`src/contracts/`)

| File                                                                 | Content                                                                                                                                                                                                                                                                                                                                                                                             | Source                     |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| `providers/brands.ts` (new, **zod-free**)                            | the one brand table both sides read: brand → default base URL (moved from `features/providers/lib/catalog.ts`), models.dev provider id (§5.3 map), connection kinds allowed, list endpoint path, auth header style, `supportsSubscription` (`anthropic openai xai copilot`), key-hint prefixes. Also the **egress allow-list** of compiled hosts (§4.1 below)                                       | L04 §5.1, §5.3, §7         |
| `entities/model.ts` (new)                                            | `ModelProfile` (§2.6, every field), `NativeEffort`, `ModelKind`, `ModelTier`, `ProfileSource`, `ModelDefaults` (§5.8 with the M2 nullability of §6 Q2), `Role` (`chat coding fast title`); re-exports `EffortLevel`, `ModelIdSchema` (moved here from `entities/conversation.ts`, re-exported there)                                                                                                | L04 §2.6, §5.8, §9.1       |
| `entities/price.ts` (new)                                            | `PriceComponents`, `PriceRule` (integer micro-USD per MTok; bounds ≤ $10,000/MTok, §7), `PriceRuleRef { id, version }`                                                                                                                                                                                                                                                                              | L04 §2.5, §7               |
| `entities/provider.ts` (new)                                         | `ConnectionKind`, `CredentialKind` (`api-key cli local none`), `CredentialStatus` (§4.1), `ConnectionStatus` (§4.2), `UsageState`, `Credential` view, `PlanInput` (`monthlyUsd` 0–10,000 or null), `AcpAgentInput` (shape only; refused in M2, §6 Q10)                                                                                                                                              | L04 §2.1, §2.2, §3, §9.1   |
| `entities/usage.ts` (new)                                            | `USAGE_PURPOSES` (closed enum of L21 §5.1, `ocr` included; `precheck`, `summary`, `tool-model` absent), `UsageSource` (`api subscription local`), `UsageRuntime`, `CostSource`, `EstimateReason`, `UsageStatus`, `UsageEventInput` (what `record` takes; `purpose` required)                                                                                                                        | L21 §2.1, §5.1, §11        |
| `views/platform.ts`                                                  | L04 §9.1 items 1–8: `ProviderBrand` + `copilot`, `acp`; `Model` (`inputPricePerMTok`/`outputPricePerMTok: number \| null`, `efforts`, `available`, `profileSource`, `kind`); `Provider` (`credentials[]`, `usageState`, `maxConcurrentRuns`; `plan` becomes `{ name, monthlyUsd \| null, nameSource }`); `UsageWindow` (`used`/`resetsInSeconds` nullable, `observedAt?`, `stale`); `ModelDefaults` | L04 §9.1                   |
| `views/agent.ts`                                                     | `ReasoningEffort` = `EffortLevel` (7 levels). The freeze commit also adds the three label strings (`none`, `minimal`, `xhigh`) in `shared/models/use-effort-labels.ts` and both locales so `pnpm check` stays green; R widens the controls (§3 R)                                                                                                                                                   | L04 §9 item 1, §9.1 item 2 |
| `rpc/providers.ts`, `providers-meta.ts`, `providers-access.ts` (new) | the 27 procedures of §2.2; `accessFor` of `providers.setDefault` reads a `DefaultsAccessRow { crosses: boolean }` from the owner's loader (role `fast`/`title` → `local-only`; `chat`/`coding` → `remote-with-approval` when `crosses`, else `remote-allowed`)                                                                                                                                      | L04 §3, L01 §3.2           |
| `events.ts`                                                          | §2.3 rows                                                                                                                                                                                                                                                                                                                                                                                           | L18 §2.6, L04 §3, L21 §3   |
| `topics.ts`                                                          | `M2_TOPIC_COLLECTIONS = ['providers', 'usage']`                                                                                                                                                                                                                                                                                                                                                     | L00 §4.6                   |
| `errors.ts`                                                          | §2.3 rows                                                                                                                                                                                                                                                                                                                                                                                           | L04 §6, R17                |

The **test brand `fake`** (L04 §2.1, L28 §5.2) is not in `ProviderBrandSchema`. Recommended: a
`TestProviderBrandSchema` (`ProviderBrandSchema.or(z.literal('fake'))`) in
`entities/provider.ts`, chosen by the Core at compose time when the build constant
`KODA_TEST_HOOKS` is true; the production bundle check (L28 AC 12) asserts no `fake` brand row and
no `FakeLanguageModel` symbol.

### 2.2 RPC procedures (27)

Access: **R** remote-allowed, **L** local-only, **RA** remote-with-approval (until M3 this throws
`rpc.forbidden` `approval`, `api/access.ts:30`), **R\*** per-input `accessFor`. Every command takes
an optional `idempotencyKey` and returns `CommandResult { value, changeSeq }`; every command
publishes `providers`. None is `sensitive`: keys never travel as values (`secretFormId` in, `masked`
out). Owner package in the last column (§3).

| Procedure                        | Kind    | Input → output (L04 §3 is normative)                                                                                                                | Access | Pkg |
| -------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | --- |
| `providers.list`                 | query   | `{}` → `Provider[]`                                                                                                                                 | R      | B   |
| `providers.models`               | query   | `{ connectionId?, enabledOnly?, kind? = 'chat' }` → `Model[]`                                                                                       | R      | B   |
| `providers.catalogue`            | query   | `{ brand }` → `Model[]` (not-connected state)                                                                                                       | R      | A   |
| `providers.profile`              | query   | `{ modelId }` → `ModelProfile & { price: PriceRule \| null, sources }` (`sources`: winning source per field, §5.3)                                  | R      | A   |
| `providers.resolveEffort`        | query   | `{ modelId, effort }` → `{ effective, adjusted }`                                                                                                   | R      | A   |
| `providers.defaults`             | query   | `{}` → `ModelDefaults`                                                                                                                              | R      | C   |
| `providers.modelUsage`           | query   | `{ modelId }` → `{ agents, defaults }`                                                                                                              | R      | C   |
| `providers.addConnection`        | command | `{ kind, brand?, name, baseUrl?, acp? }` → `Provider`                                                                                               | L      | B   |
| `providers.updateConnection`     | command | `{ id, name?, baseUrl?, enabled?, maxInFlight?, maxConcurrentRuns? }` → `Provider`                                                                  | L      | B   |
| `providers.removeConnection`     | command | `{ id, force? }` → `{ ok, unpinnedAgents }` (`force` re-points per §5.8; see §6 Q11)                                                                | L      | B   |
| `providers.addCredential`        | command | `{ connectionId, kind, label, secretFormId? }` → `Credential`                                                                                       | L      | B   |
| `providers.updateCredential`     | command | `{ id, label?, rotateOnLimit?, plan? }` → `Credential`                                                                                              | L      | B   |
| `providers.setDefaultCredential` | command | `{ connectionId, credentialId }` → `Provider`                                                                                                       | L      | B   |
| `providers.removeCredential`     | command | `{ id, force? }` → `{ ok, unpinnedAgents }`                                                                                                         | L      | B   |
| `providers.test`                 | command | `{ credentialId } \| { draft: { brand, kind, baseUrl?, secretFormId? } }` → `{ ok: true, latencyMs, models } \| { ok: false, error }`; never throws | RA     | B   |
| `providers.syncModels`           | command | `{ connectionId }` → `{ added, removed, updated }`                                                                                                  | R      | B   |
| `providers.setModelEnabled`      | command | `{ modelId, enabled }` → `Model`                                                                                                                    | R      | B   |
| `providers.discoverLocal`        | command | `{}` → `{ found: { brand, baseUrl, models }[] }`                                                                                                    | L      | B   |
| `providers.pullModel`            | command | `{ connectionId, slug }` → `{ jobId }`                                                                                                              | L      | B   |
| `providers.pullProgress`         | stream  | `{ jobId }` → `{ status, completedBytes, totalBytes }`                                                                                              | L      | B   |
| `providers.refreshUsage`         | command | `{ connectionId }` → `UsageWindow[]` (M2 source: OpenRouter `provider-api` only)                                                                    | R      | B   |
| `providers.setDefault`           | command | `{ role, modelId }` → `ModelDefaults`                                                                                                               | R\*    | C   |
| `providers.setFallback`          | command | `{ modelId \| null, enabled, allowCrossing? }` → `ModelDefaults`                                                                                    | L      | C   |
| `providers.setDefaultEffort`     | command | `{ effort }` → `ModelDefaults`                                                                                                                      | R      | C   |
| `providers.setModelOverride`     | command | `{ catalogueKey, patch }` → `ModelProfile`                                                                                                          | L      | A   |
| `providers.setPriceOverride`     | command | `{ catalogueKey, rule }` → `{ id, version }`                                                                                                        | L      | A   |
| `providers.refreshCatalogue`     | command | `{}` → `{ changedModels, newPriceVersions }`                                                                                                        | L      | A   |

Metadata: `providers.test`, `syncModels`, `discoverLocal`, `refreshCatalogue` and `pullModel` are
`heavy` with `timeoutMs` = setting `providers.testTimeoutSeconds` + 5 s (test), 20 s (sync,
discovery), 30 s (refresh). `providers.pullProgress` is a stream with credit like `feed.changes`.

**Deferred**: `providers.subscriptionOptions` (needs L05 runtime detection, M6). Its contract entry
is added at M6; until then the renderer's capability gate hides "Use my subscription" and shows the
quiet line of L26 §5.9. **L21 adds no RPC in M2**: `usage.today` is M3, `reports.*`,
`usage.agentStats`, `usage.costOf`, `usage.setAlertRule` are M8. No `test.*` procedure is needed in
M2 (L28 §3 `test.fakeModel.*` arrives with chat at M3); fakes are reached through env and fixtures.

### 2.3 Error codes, events, topics, settings, kernel meta

| Kind                     | Add for M2                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Ref                   |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| Errors, retryable        | `provider.rate_limited`, `provider.overloaded`, `provider.timeout`, `provider.unreachable`, `provider.local_unreachable`, `provider.bad_response` (retry once)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | L04 §6                |
| Errors, not retryable    | `provider.auth_failed`, `provider.billing`, `provider.usage_limit`, `provider.invalid_url`, `provider.insecure_url`, `provider.model_unavailable`, `provider.model_not_found` (in §3, missing from §6: add the row), `provider.context_overflow`, `provider.content_filtered`, `provider.no_model`, `provider.catalogue_invalid` (§6 says "—": recommend `false`), `provider.pull_failed`, `provider.subscription_unsupported`, `provider.plan_invalid`, `provider.name_taken`, `provider.label_taken`, `provider.not_found`, `provider.not_removable`, `provider.in_use`, `provider.override_invalid`, `provider.not_local`, and **`provider.limit_reached`** (new, for §5.12 caps; §6 Q9) | L04 §6, R17           |
| Errors deferred          | `runtime.not_installed`, `provider.cli_signed_out` (M6); `usage.invalid_filter`, `usage.not_found`, `usage.report_timeout` (M8); `usage.mirror_invalid` (M10)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | L05, L21 §6           |
| Events, persisted        | `provider.credential_failed { providerId, credentialId, code }`, `provider.defaults_changed { role, fromModelId, toModelId \| null }`, `usage.limit_reached { providerId, credentialId, windowKey?, resetsAt? }` (M2 producer: OpenRouter `credits` at `used = 1`)                                                                                                                                                                                                                                                                                                                                                                                                                          | L18 §2.6, L04 §3      |
| Events, bus only         | `provider.connected`, `provider.disconnected`, `provider.models_synced`, `catalogue.refreshed`, `price_rule.added { priceRuleId, version }`, `usage_window.updated`, `usage_window.reset`, `usage.recorded { usageEventId, runId?, rootRunId?, agentId?, billedMicro, equivalentMicro }`                                                                                                                                                                                                                                                                                                                                                                                                    | L04 §3, L21 §3        |
| Domain bus (M1 owed, P4) | a typed `DomainBus` in `kernel/` keyed by the bus-only rows of `events.ts`, given to every module through compose. M2 producers need it; M1's `agent.duplicated`, `template.saved`, `template.deleted` start emitting through it in the same commit                                                                                                                                                                                                                                                                                                                                                                                                                                         | m1-integration-owed   |
| Topics                   | `providers` (every L04 command; usage-window updates coalesced to 1/s, L04 §8), `usage` (`usage.recorded`, coalesced to 1/s, L21 §3)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | L00 §4.6              |
| Settings                 | none new if §6 Q16 is resolved as recommended (fixed 60 s discovery interval). Read by M2: `providers.testTimeoutSeconds`, `providers.maxRetries`, `catalogue.refreshHours`, `catalogue.networkRefresh`, `timezone`, the `runtimes.*` flags (for the `cli` refusal)                                                                                                                                                                                                                                                                                                                                                                                                                         | L26 §5.1              |
| `kernel_meta`            | `catalogue.lastRefreshAt`, `catalogue.failuresToday` (`{ day, count }` for "max 3 tries/day", §5.3)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | L04 §5.3              |
| Message keys (en, pt-BR) | every new code; `providers.role_consent.title`, `providers.role_consent.fast`, `providers.choose_default_credential`, `providers.subscription_not_allowed { brand }`, `effort.adjusted { from, to, model }`, `providers.no_reasoning_control`, `providers.price_unknown`, `onboarding.connect.error` + Retry, `onboarding.connect.cli_in_labs`, `onboarding.connect.ollama_not_running`, labels `effort.none/minimal/xhigh` and `agents:model.efforts.<level>.description` for the three                                                                                                                                                                                                    | L04 §9, §11; L26 §5.9 |

### 2.4 Migrations (coordinator writes them; implementers request changes)

R98 (b) applies: a column that references a table of a later milestone is not created early. Every
table below is STRICT and gets a schema test (`db-migration` skill); `m1-schema.test.ts`'s
"every table is listed in L02 §2.3" check extends to them.

| Id                              | Tables                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Ref                |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| `20261218000000_providers_init` | `provider_connections` (§2.1; `UNIQUE(lower(name))`; `default_credential_id REFERENCES provider_credentials ON DELETE SET NULL` — the two tables reference each other, which SQLite accepts because both exist, in the same migration, before any DML; the schema test inserts and deletes through both FKs); `provider_credentials` (§2.2) **without `host_id`** (FK `hosts`, M10) and without the per-machine system-login index (needs `host_id`; M6 adds `UNIQUE(runtime) WHERE kind='cli' AND config_dir IS NULL`, M10 rebuilds it with `IFNULL(host_id,'')`); `UNIQUE(connection_id, lower(label))`; `models` (§2.3, indexes `(connection_id, enabled)`, `(catalogue_key)`); `catalogue_snapshots`, `model_overrides` (§2.4); `price_rules` (§2.5, index `(catalogue_key, effective_from)`, `UNIQUE(catalogue_key, version)`); `plan_periods` (§2.8, no FK); `usage_windows`, `usage_window_history` (§2.7) | L04 §2, R98        |
| `20261218000100_model_defaults` | **`model_defaults`** (new; §6 Q1): one row `id = 1` with `chat_model_id`, `coding_model_id`, `fast_model_id`, `title_model_id`, `fallback_model_id` (all nullable TEXT, no FK: they name `models.id`, which is a rebuildable projection), `fallback_enabled` (0/1, default 1), `fallback_allow_crossing` (0/1, default 0), `effort` (CHECK in the ladder, default `'medium'`), `rev`, `updated_at`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | L04 §5.8, §5.9     |
| `20261218000200_usage_init`     | `usage_events` (every §2.1 column incl. `origin`, `fallback_hop`, `mirror_flag`, `calls`; generated stored `tokens_total`, `billed_micro`, `equivalent_micro`; `CHECK(purpose IN (…))` from `USAGE_PURPOSES`; all §2.1 indexes; `UNIQUE(idempotency_key)`); `usage_hourly` (§2.3, nulls stored as `''`); `usage_cumulative` (§2.2; no writer until M6, created now so M6 needs no migration)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | L21 §2.1–§2.3, §11 |

Not in M2: `usage_alert_rules`, `usage_alert_state` (M8), `sync_jobs` (L22, M3), `acp_agents` and
`runtime_*` (L05, M6). Brand rows (§2.1 "one row per catalogue brand") are **seeded by code** at
boot (package B, idempotent insert of missing `removable = 0` rows), not by the migration: their
ids are ULIDs from `kernel/ids` and the brand list lives in `providers/brands.ts`.

### 2.5 `compose` wiring points

`src/core/api/compose/` gains one file per module, each one block in `compose.ts`, in this order:

1. kernel: `DomainBus` (§2.3).
2. `catalogue` (`compose/catalogue.ts`): bundled snapshot path from `resources/`, `CatalogueFetch`
   from provider-net (late), `Jobs` from storage, settings reader.
3. `usage` (`compose/usage.ts`): `PriceRules` from catalogue, settings `timezone`, clock.
4. `provider-net` (`compose/provider-net.ts`): `SecretStore` from secrets, `UsageRecorder` from
   usage, the egress allow-list (compiled hosts + user base URLs from providers, late), proxy env.
5. `providers` (`compose/providers.ts`): catalogue, provider-net, secrets (`claimForm`,
   `peekForm`, `deleteOwned`), `Jobs`, `AgentModelRefs` from agents, `DefaultsHooks` from
   model-policy (late). Boot (not in safe mode): seed brand rows; first discovery probe; OpenRouter
   poll scheduler; a sync for connected connections whose `models_synced_at` is older than 24 h.
6. `model-policy` (`compose/model-policy.ts`): providers directory, catalogue profiles,
   `AgentModelRefs`. Then **swap** `catalog: unknownModels` in `compose/agents.ts` for
   model-policy's `ModelCatalog`, inject `ModelCrossing` into agents (for `modelChangeCrosses`),
   and inject `ModelCheck` into engine conversations.
7. api: `routes/catalogue.ts`, `routes/providers.ts`, `routes/model-policy.ts` merged under the
   `providers` namespace in `router.ts`; `accessLoaders` gains `'providers.setDefault'`.
8. Storage: register providers' `ImportSanitizer` contribution (L02 AC 41) and the export exclusion
   of nothing new (secrets are already excluded; `catalogue_snapshots` stays exported).

Safe mode (L01 §5.3): no catalogue refresh, no discovery, no OpenRouter poll, no background sync;
the RPC surface still answers from the database.

The coordinator writes the three stub routes files (every handler `notImplemented(path)`) and the
facade interfaces in them, exactly as in M1.

### 2.6 `package.json`, scripts, configs, test helpers

- **Dependencies** (production, Core only; exact pins chosen at freeze, all `m2-verify`):
  `ai` (7.x; the spike ran `7.1.4`), `@ai-sdk/anthropic` (4.x), `@ai-sdk/openai` (4.x),
  `@ai-sdk/google` (4.x), `@ai-sdk/xai` (5.x), `@ai-sdk/mistral` (4.x), `@ai-sdk/deepseek`
  (version not in `docs/research/2026-12-tech-stack.md`; verify it exists for v7, else use
  `@ai-sdk/openai-compatible` for DeepSeek), `@ai-sdk/openai-compatible` (3.x; custom endpoints
  and LM Studio), `@openrouter/ai-sdk-provider` (3.x; needed for provider-reported `usage.cost`,
  L21 AC 5 — or openai-compatible if it surfaces `cost`). Ollama: `@ai-sdk/openai-compatible`
  against Ollama's OpenAI-compatible endpoint **unless** it cannot carry `think` (L04 §5.6 Ollama
  row); then `ollama-ai-provider-v2`. Decide with evidence (§6 Q14). No `undici`: the HTTP funnel
  uses `node:https`/`node:http` with a custom `lookup` (§4.1).
  The **Why**: ADR 0002 item 4 already chose AI SDK 7; M2 needs it for the one-token connection
  test (L04 §5.5) and the effort mapping AC (L04 AC 9), and M3 reuses the same factory.
- **Resources**: `resources/catalogue.json.gz` (≤ 600 KB), `resources/models.overrides.json`,
  `resources/plans.json`; electron-builder `extraResources` for `resources/**`; the Core reads them
  through a `Resources` path port (packaged vs dev).
- **Scripts**: `catalogue:update` (`node --experimental-strip-types scripts/catalogue.ts`:
  downloads models.dev, filters by the brand map, validates, writes the gz; run by hand and
  committed, §6 Q4); `test:smoke` (Vitest project `smoke`, opt-in, L28 §5.8). Update AGENTS.md's
  command table.
- **Build constants**: `KODA_TEST_HOOKS` (`define` in `electron.vite.config.ts`,
  `vite.web.config.ts`, `env.d.ts`); `test:contract:real` and `e2e:electron` build with it on.
  In test builds the Core reads `KODA_TEST_PROVIDER_BASE` (L28 §5.3) to point every brand,
  models.dev and the loopback discovery probes at the fake server.
- **Vitest**: project `smoke` (`test/smoke/**/*.smoke.ts`, Node, egress guard off); a setup file
  `test/setup/egress-guard.ts` for `node` and `contract` projects that fails any socket to a
  non-loopback address (L28 §5.3 "Egress guard", AC 19) with a positive-control test.
- **ESLint**: (1) `ai`, `@ai-sdk/*`, `@openrouter/*`, `node:http`, `node:https`, `node:net`,
  `node:tls` and the global `fetch` are allowed in `src/core/provider-net/**` only (plus the
  existing `core/host/dev-attach.ts`); every other Core module reaches the network through
  provider-net's ports. (2) The renderer may import `@koda/contracts/providers/brands` (zod-free).
- **Test helpers** (only `*.test.ts` may import): `test/fake-provider-http/` (the L28 §5.3
  fixture: loopback server; per-brand model-list shapes; OpenAI-compatible `/models`; Ollama
  `/api/version`, `/api/tags`, `/api/show`, `/api/pull` stream; LM Studio `/api/v0/models`;
  OpenRouter `/api/v1/key`; models.dev `api.json`; scripted 200, 401, 402, 429 + `retry-after`,
  503, redirect to another host, and no answer; records every request), and
  `test/fake-model/` (`FakeLanguageModel` implementing the AI SDK 7 language-model interface,
  `MockLanguageModelV4`-compatible, script schema of L28 §5.2). The coordinator lands both as
  skeletons in the freeze so every package can test against them; package D owns them afterwards.
- **Contract harness**: each Core package writes its suite (`catalogue`, `providers`,
  `model-policy` `.contract.ts`; coordinator decision at the freeze, `m2-team-brief.md` rule 9); R
  makes the mock pass them and owns the canary scan. The real leg starts the fake provider server
  and passes its URL as `KODA_TEST_PROVIDER_BASE`.
- **CI**: the `contract` job runs the providers suite on both legs; `test:smoke` runs only on
  `workflow_dispatch` with repository secrets, never on forks (L28 §5.8).

## 3. Implementer work packages

Owned directories are disjoint. Each Core package is a new module made with `add-core-module`,
fills its own `src/core/api/routes/<file>.ts` with `add-rpc-endpoint`, and follows the
`add-provider` skill for brand-specific work. Schema changes go through the coordinator
(`db-migration`). Only package D opens sockets (lint rule §2.6).

### A. Catalogue, profiles, price rules, effort (L04 §2.4–§2.6, §5.3, §5.6)

- **Goal**: load and validate the bundled snapshot (gz, Zod, size and number bounds of §7); map
  models.dev entries to `ModelProfile` (tier rule of §5.4, inferred profile for unknown slugs,
  capability fields default to "absent"); Koda overrides file and user overrides (JSON merge
  patch, `provider.override_invalid`); the §5.3 merge order with a per-field winning source;
  background refresh (boot + 60 s, then `catalogue.refreshHours`; `If-None-Match`; 15 s; 25 MB;
  on failure keep the active snapshot, retry in 1 h, max 3/day; off when
  `catalogue.networkRefresh` is false); new `price_rules` versions on price change (append-only;
  first version of each key `effective_from = 0`, §6 Q20); `user` rules win; `priceRuleAt(key,
at)`; `resolveEffort` (§5.6 rounding: ties go lower, never to `none` while another level
  exists) and `nativeEffort(profile, level)` returning the exact `providerOptions` fragment for
  every family row of §5.6. Parse and merge run in a module-local `worker_threads` worker (§6 Q7).
  `scripts/catalogue.ts` and the three `resources/` files.
- **Owns**: `src/core/catalogue/`, `src/core/api/routes/catalogue.ts`, `scripts/catalogue.ts`,
  `resources/`.
- **Ports**: offers `Catalogue` (`lookup(cataloguePrv, slug)`, `brandModels(brand)`,
  `profile({ catalogueKey, slug, reported?, local? })` with sources, `onRefreshed(cb)`),
  `PriceRules` (`priceRuleAt`, `current(key)`), `Effort` (`resolve`, `native`). Consumes
  `CatalogueFetch` (D; fake), `Jobs` (storage), `SettingsReader`, `Resources`.
- **ACs (L04 §10)**: 6, 9 (the mapping table: unit tests per family and level; the payload
  through a real AI SDK model is D's half), 15, 16, 37 (catalogue half: a refresh never sets
  `enabled`); L21 invariant 10 (with F).
- **Deps**: none beyond the freeze. Start first.
- **Skills**: `add-core-module`, `add-rpc-endpoint`, `add-provider`.

### B. Connections, credentials, sync, test, discovery (L04 §2.1–§2.3, §2.7–§2.8, §4, §5.1–§5.2, §5.4–§5.5, §5.7, §5.11 OpenRouter, §9)

- **Goal**: the 16 procedures of §2.2 marked B; brand-row seeding; the credential state machine
  (§4.1, including "transient failure on `ok` does not flip") and derived connection status
  (§4.2, local "answered in the last discovery round"); 0–8 credentials, first one becomes
  default, removing the default promotes none (`providers.choose_default_credential`);
  `removeCredential` with `provider.in_use` / `force` clearing pins in one transaction through
  `AgentModelRefs`; `secrets.claimForm` in the owner's transaction with owner `provider` and
  `ownerId` = the credential id (§6 Q21); `secrets.deleteOwned` on credential and connection
  removal; `maskKey` once on save; `cli` credentials refused (`provider.subscription_unsupported`
  for `google` always, and for every brand in M2 — runtimes are M6); the system test after key
  save; model sync (§5.4: one transaction per connection, idempotent, `available = 0` instead of
  delete, first-connect enable ≤ 6 using `models_synced_at IS NULL` as the "first connect"
  marker, OpenRouter none, local all); `discoverLocal` (loopback only) and `pullModel` as a
  `jobs` job with `pullProgress`; `plan_periods` (open/close on change and removal) and
  `updateCredential` plan rules; the OpenRouter `credits` window polled every 15 min while
  connected (§5.11, `usage_windows` writes, `usage_window.updated`, `usage.limit_reached` at
  `used = 1`, coalesced `providers` change); `selectCredential`, `concurrency`, `limitResetAt`
  ports; view assembly of §9 (`Provider`, `Model`, `Credential`); limits of §5.12
  (`provider.limit_reached`); the L02 import sanitizer contribution (imported credentials lose
  `secret_id` and become `untested`; every non-null `base_url` listed in `endpoints`).
- **Owns**: `src/core/providers/`, `src/core/api/routes/providers.ts`.
- **Ports**: offers `ProviderDirectory` (connections, credentials, model rows, `isConnected`,
  `model(modelId)`), `selectCredential(connectionId, agent)`, `concurrency`, `limitResetAt`,
  `ProvidersImportSanitizer`. Consumes `Catalogue`/`PriceRules` (A), `ProviderNet` (D),
  `SecretStore` (secrets), `Jobs`, `AgentModelRefs` (agents: list pins of a credential, unpin in
  tx, references to a model), `DefaultsHooks` (C: `onConnectionRemoved(tx, id)`,
  `onFirstConnected(tx, id)`).
- **ACs (L04 §10)**: 1, 2, 3, 4, 5, 14 (as a `selectCredential` port test), 17, 18, 23 and 24
  (command half: refusal at `add/updateConnection`; the transport half is D's), 25, 29 (with a
  seeded `cli` row, since `cli` credentials cannot be added in M2), 32 (seeded `cli` row), 33
  (OpenRouter source), 37, 40 (first half: `in_use`, `force`, "Choose a default credential";
  the held run is M3), 43. L03 AC 58 (`providers` published when an orphaned provider secret is
  re-entered). L02 AC 41.
- **Deps**: A, D, C through fakes.
- **Skills**: `add-core-module`, `add-rpc-endpoint`, `add-provider`.

### C. Model policy: defaults, roles, fallback config, reachability, crossing (L04 §5.8, §5.9 rules; L10 and L06 consumers)

- **Goal**: `model_defaults` (one row) and the five procedures marked C; `setDefault` with its
  `accessFor` loader (`crosses` computed from the stored default to `modelId`), `model.unavailable`
  for a model not `available` or whose connection is not connected; `setFallback`
  (`allowCrossing` local-only); `setDefaultEffort`; the resolution chain of §5.8 and the one-shot
  qualification (`runtime = 'native'` only in M2; L05 `oneShot` joins at M6); "Boundary for
  one-shot calls" (R97); re-resolution on connection removal (`chat`/`coding` by the chain;
  `fast`/`title` become `null`), `provider.defaults_changed` per changed role; on the first
  connected connection, set unset `chat`/`coding` to its first enabled flagship (§6 Q2);
  `modelUsage`; internal ports `resolveRole`, `isReachable`, `isCrossingHop` (§5.9 rule over
  connection and L21 `source`). **Consumer wiring it owns**: a real `ModelCatalog` for agents
  (`status`: `ok`, `missing`, `provider-disconnected`; `isModelAvailable`; `defaultChat`), the
  real `modelChangeCrosses` in `agents/update.ts` (replaces the fail-closed `changesModel`), and
  a `ModelCheck` port in engine conversations so `conversations.update` fails `model.unavailable`.
- **Owns**: `src/core/model-policy/`, `src/core/api/routes/model-policy.ts`, and these edits:
  `src/core/agents/{ports.ts,update.ts,defaults.ts}` (crossing port and its fake),
  `src/core/engine/conversations/update.ts` and `src/core/engine/ports.ts` (`ModelCheck`).
- **Ports**: offers `resolveRole`, `isReachable`, `isCrossingHop`, `ModelCatalog` (agents),
  `ModelCheck` (engine), `DefaultsHooks` (B), `DefaultsAccessLoader`. Consumes
  `ProviderDirectory` (B), `Catalogue` (A), `AgentModelRefs` (agents).
- **ACs**: L04 22 (event half; the inbox item is a M7 producer), 28 (`resolveRole` returns `null`
  for a subscription-only fixture; the "no call for a title" half is M3), 30, 34 and 44
  (`isReachable` port; the compaction and `delegate` halves are M3/M7), 38 (unit half: setting
  `title` from a `device:` principal is `rpc.forbidden`; removal leaves `defaults.title = null`
  and emits `provider.defaults_changed { toModelId: null }`), 41 (classification half: a
  same-connection, same-source change applies at once from a device; a crossing change is refused
  until M3 approvals). L10 AC 31 (same split) and AC 21 (second half: with a connected provider,
  `onboarding.createTeam` gives agents `ModelDefaults.chat` and `modelStatus: 'ok'`). L06
  `conversations.update` `model.unavailable` (the L06 §3 error row).
- **Deps**: B (fake directory).
- **Skills**: `add-core-module`, `add-rpc-endpoint`.

### D. Provider net: egress, HTTP funnel, adapters, retry, fakes (L04 §5.5, §5.7, §5.10, §6, §7; L03 §5.6, §5.11)

- **Goal**: the only Core code that talks to vendors.
  1. **HTTP funnel** `providerFetch(target, request)`: allow-listed hosts only (§4.1), DNS
     resolved once and the socket pinned to the checked address, `redirect: 'manual'` with
     same-host follow only (auth header dropped otherwise), per-request timeouts (first byte 90 s,
     idle 120 s, test `providers.testTimeoutSeconds`), body caps, `HTTPS_PROXY`/`NO_PROXY` via
     CONNECT (§6 Q8), latency measured to response headers.
  2. **URL policy** for user base URLs: `http(s)` only (`provider.invalid_url`); `http` only for
     loopback, RFC 1918, `.local`, `100.64.0.0/10` (`provider.insecure_url` otherwise); never
     link-local or cloud-metadata addresses (§6 Q5).
  3. **Key injection**: `SecretStore.resolve(ref, { targetOrigin })` at send time, header per
     brand (`providers/brands.ts`), only towards the connection's own origin; keys never in URLs
     (Google uses the header form, `m2-verify`).
  4. **Error mapping** HTTP/body → §6 codes (`auth_failed` vs `billing` vs `usage_limit`), with the
     raw body passed through `redactor.redact` and cut to 2 KiB before it goes into
     `KodaError.detail` (never shown raw, never in events).
  5. **Brand adapters**: list-models probes and parsers per brand (OpenRouter validated through
     `/api/v1/key`, because its `/models` needs no key, `m2-verify`); custom `/models` with the
     1-token fallback; Ollama and LM Studio discovery on `127.0.0.1` and `::1` (800 ms), LAN
     servers by hand (3 s); Ollama pull stream; OpenRouter key poll.
  6. **AI SDK factory** `languageModel(connection, credential, slug)` passing the funnel as
     `fetch` to every `@ai-sdk/*` factory (`m2-verify` that each accepts `fetch`), and the
     **one-shot gateway** `oneShot({ modelId, purpose, prompt, maxOutputTokens, effort?,
attribution })` that applies `Effort.native`, calls the model, and writes exactly one
     ledger row through `UsageRecorder.record` (purpose required by type, L21 §5.1 rule).
     Used in M2 by the connection test; reused by M3's native runtime.
  7. **Retry primitives** of §5.10: retryable classification, full-jitter backoff with an injected
     seeded random, hint parsing (`retry-after-ms`, `retry-after` seconds or date, vendor reset
     headers), the 60 s ceiling; the AIMD limiter per connection (halve on 429 for 60 s, +1 per
     successful minute). Run-level use is M3.
  8. **Fakes**: `test/fake-provider-http/` and `test/fake-model/` (from the freeze skeletons);
     the `fake` brand factory, registered only with `KODA_TEST_HOOKS`.
- **Owns**: `src/core/provider-net/`, `test/fake-provider-http/`, `test/fake-model/`,
  `test/smoke/`.
- **Ports**: offers `ProviderNet` (`probe`, `listModels`, `discoverLocal`, `pull`,
  `openRouterKey`, `fetchCatalogue` = `CatalogueFetch`, `languageModel`, `oneShot`), `Retry`,
  `Concurrency limiter`. Consumes `SecretStore` and `SecretRedactor` (secrets), `UsageRecorder`
  (F; fake), `Effort` (A; fake), the allow-list source (B; fake).
- **ACs**: L04 9 (payload half, through `FakeLanguageModel` recording `providerOptions`), 10 and
  11 (as primitive tests with the fake clock and seeded random; the run-level fallback is M3),
  23 (URL policy), 24 (redirect), 42 (limiter half only); L28 AC 5 (strict fake model), 12
  (`FakeLanguageModel` absent from the production bundle), 19 (egress guard and fake server
  statuses for every brand shape). L21 AC 2 (a `oneShot` without `purpose` fails to type-check)
  and AC 5 (OpenRouter `usage.cost` stored with `cost_source = provider`, through F).
- **Deps**: F and A through fakes.
- **Skills**: `add-core-module`, `add-provider`.

### F. Usage ledger, write path (L21 §2.1–§2.3, §5.1–§5.3, §5.6, §5.8, §5.10)

- **Goal**: `record(UsageEventInput)` — synchronous insert on the writer thread plus the
  `usage_hourly` upsert in the same transaction; idempotency key of §5.2 (replay ignored);
  normalisation and clamping of reported counts; cost by §5.3 (BigInt products, one rounding per
  row, tier on the whole request, fallbacks for missing components, provider-reported cost first,
  `local` = 0, `subscription` = API-equivalent); `local_bucket`/`local_weekday` from the
  `timezone` setting at insert (needs a time-zone-aware fake clock; §6 Q20); estimates of §5.8
  for rows the caller marks (`aborted`, `no-usage`, `partial`); `usage.recorded` on the bus and
  the coalesced `usage` topic; `maxNextCallCost` (L09 will call it at M3; cheap now). No `UPDATE`
  of fact columns anywhere (static test).
- **Owns**: `src/core/usage/`.
- **Ports**: offers `UsageRecorder` (`record`), `CostCalculator` (pure), `maxNextCallCost`.
  Consumes `PriceRules` (A; fake), `SettingsReader` (`timezone`), clock, `DomainBus`.
- **ACs (L21 §10)**: 2 (with D), 3, 4, 5 (with D), 6, 7 (row level; the aggregate `billedUsd =
null` half is M8), 8 (record-path half: a row given with no usage gets the estimator fake's
  counts and `estimate_reason = aborted`; the stream half is M3), 12, 20, 21 (ledger half: no
  stored or generated column sums billed and equivalent); invariants 5, 7, 9 and 10 of §5.10 over
  a generated ledger (AC 14 partial; 1–4, 6, 8, 11 need reports or `spend`, M3/M8).
- **Deps**: A through a fake `PriceRules`.
- **Skills**: `add-core-module`.

### R. Renderer: providers store, onboarding step 2, effort UI, mock Core, contract suite (L30 §5.3, §5.9 row 18; L04 §9; L26 §5.9)

One implementer, two batches (split across two implementers if the team has seven).

- **Batch R-a: data, mock Core, contract suite.**
  - `services/`: delete the legacy `providers.list/models/defaults` adapter and the `providers`
    group of `mock.ts` (L30 §5.3 row "M2"); add `providers.*` and `secrets.createForm`,
    `secrets.submitRequested`, `secrets.cancelRequested` handlers to `mock-core/handlers/`
    (`providers.ts`, `providers-models.ts`, `secrets.ts`) and to `implemented.ts` at `'0.3'`;
    `procedures.ts` entries with topics; procedure-meta copy for the new paths.
  - **Mock fixtures** (`mock-core/seed.ts`, a new `mock-core/providers-seed.ts` built from
    `mocks/providers.ts`):
    - `?seed=empty` equals a fresh real Core: one disconnected `removable = false` row per
      catalogue brand (names and order from `providers/brands.ts`), no credential, no model rows,
      `ModelDefaults` all null, `effort: 'medium'`, fallback `{ null, enabled: true,
allowCrossing: false }`. The contract suite depends on this parity.
    - The demo seed keeps the screens rich: connection ids `fixtureId('prv', <legacy slug>)`;
      model ids **`<prv_id>:<slug>`** (fix `mock-core/seed.ts:101` so agents and templates
      reference them); `efforts` per family from L04 §5.6 (Claude 5.x `none…max`, GPT reasoning
      `none minimal low medium high xhigh`, Gemini 3 `low high`, local `[]`, etc.);
      `profileSource: 'catalogue'`, `available: true`, `kind: 'chat'`; prices as today except
      OpenRouter routes with no price (`null`, "Price unknown"); API-key providers have
      **no usage windows** (L04 §9 item 10) and `usageState: 'not-applicable'`; the subscription
      demo connection keeps `usageState: 'reported'` windows and a plan whose `nameSource` is
      `user`; `credentials[]` with `masked` hints built by the same `maskKey` and labels
      ("Work key"). One model per connected provider is a `fallback`-eligible flagship so the
      Defaults tab has a crossing example.
    - Scripted outcomes, never a stored key: the mock's `submitRequested` keeps only the hint
      and a classification of the value (`/invalid|wrong/` → 401, `/timeout/` → no answer), then
      drops the value. `providers.test` returns `provider.auth_failed` / `provider.timeout` /
      `{ ok: true, latencyMs: 420, models: <brand catalogue count> }` accordingly;
      `discoverLocal` finds Ollama with 2 models in the demo seed and nothing in `?seed=empty`;
      `pullModel` emits three progress frames on the mock clock and then syncs.
  - Contract suites: the shape cases for all 27 procedures are written by A, B and C in their own
    files (`m2-team-brief.md` rule 9); R makes the mock leg pass them; behaviour cases for `providers.test` (401 →
    `error` status; 200 → `ok`), `removeCredential` (`in_use` then `force`), `setDefault` and
    `syncModels` idempotence added to `behaviour.list.json`; a canary scan of the recorded RPC
    traffic for the key bytes typed into the Secure Form (L04 AC 1, L26 AC 10).
- **Batch R-b: screens.**
  - `features/providers/store.ts` (L30 row 18): data through `useQuery`/`runCommand`; `tab`,
    `selectedId`, `addOpen`, `drawerModelId` stay; `fallback`/`defaultEffort` move to
    `ModelDefaults`; `pickFallback` only as the initial suggestion; `saveKey` → Secure Form then
    `providers.addCredential({ secretFormId })`; delete `simulateConnectionTest` and `standInKey`
    (`lib/connection.ts`); brand data from `@koda/contracts/providers/brands`.
  - L04 §9 UI items 2–9 and 11: `EffortSlider levels`, hidden slider and pill with `[]` ("No
    reasoning control"), `providers.resolveEffort` on model change with the `effort.adjusted`
    toast in `EffortControl`, agents `ModelPicker` and `ModelSection`, composer `ModelPicker`,
    `HomeSettingsTab`, `DefaultsSection`, automations `AdvancedFields`; "Price unknown"; credentials
    list with default radio and "Use when at limit"; the `allowCrossing` switch and the
    role-consent sentences; "Choose a default credential"; Models drawer "Edit capabilities" and
    "Used by"; Usage card unknown/stale texts.
  - Onboarding step 2 (L26 §5.9): `KeyStatus` gains `error`; the key field is a Secure Form;
    "Test" → `providers.test({ draft })`; `ok` → `providers.addCredential` on the seeded brand
    connection (§6 Q3) and "Connected · N models"; auth → `invalid`; network/timeout → `error`
    with Retry; Ollama via `discoverLocal`; Other = base URL + optional key → `custom`; "Use my
    subscription" hidden (capability gate) with the quiet Labs line; no key in reducer state.
  - Every other reader of `services.providers` (the ~18 files of §1) moves to
    `useQuery('providers.models' | 'providers.list')`; lower the ratchet in each commit.
- **Owns**: `src/renderer/src/features/{providers,onboarding}/`, `services/`, `shared/models/`,
  `design-system/primitives/{EffortSlider,EffortPill,ModelSelect,effort-levels}.*`,
  `mocks/providers.ts`, the provider-reading lines of the other features listed above,
  `test/contract/providers-canary.contract.ts`, `e2e/` provider and onboarding specs, and the locale
  entries it adds (strings other packages need go through R as requests).
- **ACs**: L04 1 (renderer half), 7 (agent editor: rounding, `adjusted: true`), L26 10 (Playwright
  against a real Core with the fake provider: 401 → `invalid`, no answer → `error`, canary scan of
  renderer state, RPC payloads and logs), L30 store-migration ACs for row 18, the ratchet lowered.
- **Deps**: freeze only for R-a; R-b needs B and C merged for the real-Core e2e, and works on the
  mock until then.
- **Skills**: `wire-feature-store`.

## 4. Security requirements (all packages; reviewers check each)

### 4.1 Rules

1. **Keys only in the vault.** A key enters through the Secure Form (`secrets.createForm` +
   `submitRequested`), is claimed by `providers.addCredential` in the same transaction that
   creates the credential, and is read only by `SecretStore.resolve` inside provider-net at send
   time. No module keeps a key in a long-lived object, a cache, a job payload or a closure that
   outlives the request. The renderer never holds it in a store or reducer (L03 §5.4, L30 row 18).
2. **Never in logs, events, errors, RPC results or the ledger.** RPC returns `masked` only.
   `providers.test` returns `{ ok: false, error }` with the catalogued code and params; `detail`
   is the redacted, size-capped provider body and is never rendered raw. Domain events carry ids
   and codes, never URLs with credentials or bodies. A canary test (I2) scans the database, logs,
   events, RPC traffic and the fake server's recorded requests (where the key is expected only in
   the auth header) after the providers contract suite and the onboarding e2e.
3. **Redaction of provider error bodies.** Every body or header text from a vendor passes
   `redactor.redact` before it reaches `KodaError.detail`, a log line or `last_error`
   (`last_error` stores the code only, §2.2). The key just used is primed in the redactor by
   `resolve`, so a body echoing it is caught by layer 1.
4. **Egress allow-list.** provider-net connects only to: the compiled hosts of
   `providers/brands.ts` (each brand's API host and `models.dev`); hosts of user-configured base
   URLs (custom and LAN `local` connections) as stored; `127.0.0.1`/`::1` for discovery. Any other
   host is refused before DNS. Redirects are followed only to the same origin; a cross-origin
   redirect is not followed with the auth header (L04 AC 24) and fails `provider.bad_response`.
   Keys are attached only for the credential's own connection origin
   (`resolve(..., { targetOrigin })`).
5. **SSRF guard for custom base URLs.** L04 §7 exempts user-chosen hosts from the private-address
   rule (L03 §5.11 "Hosts the user explicitly configured"), so a LAN Ollama works. Still always
   applied: scheme `http(s)`; `http` only for loopback, RFC 1918, `.local` and `100.64.0.0/10`
   (`provider.insecure_url` for a public `http` URL with a key); **never** link-local
   (`169.254.0.0/16`, `fe80::/10`), cloud metadata addresses or `0.0.0.0/8`, including through
   IPv4-mapped or NAT64 forms, mirroring L03 §5.11's "never exempt" list; the socket is pinned to
   the checked address (no DNS rebinding between check and connect); no userinfo in the URL. This
   is a spec edit to L04 §7 (§6 Q5).
6. **Local discovery is loopback only.** Probes go to `127.0.0.1:11434` and `127.0.0.1:1234` (and
   `::1`), never to `localhost` names that could resolve elsewhere, never scan a LAN; Koda never
   creates a connection without the user's click (§5.7).
7. **Untrusted catalogue and listings.** models.dev bodies, listing responses and pull progress are
   Zod-parsed with size caps (25 MB catalogue, 2,000 models, bounded numbers); profile text is
   plain text in the UI; a refresh never enables a model (AC 37).
8. **Consent boundaries stay local-only**: `setFallback` (`allowCrossing`), `rotateOnLimit`
   (`updateCredential`), `setDefault` for `fast`/`title`, every credential and connection command.
9. **Child processes**: none in M2. (Ollama pull is HTTP; CLI runtimes are M6.)

### 4.2 Review focus

A security reviewer reads all of package D and the Secure Form paths of B and R; the merge of D
requires the canary scan green and a test per rule 4–6.

## 5. Merge order and exit gate

### 5.1 Merge order

Serial queue. At **every** merge: `pnpm check` green on the three OS legs, `pnpm format:check`,
no new lint suppression without a reason, review done, every in-scope AC has a test named after it.

| #   | Merge                                                                     | Also green at this merge                                                                                                            |
| --- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| 0   | Coordinator freeze (§2), stub routes, migrations, configs, fake skeletons | `pnpm build`, `e2e`, `e2e:electron`; migration schema tests; every M2 path served as `rpc.not_found`; egress-guard positive control |
| 1   | A catalogue                                                               | snapshot validation in CI (no network); bundle budget ≤ 600 KB                                                                      |
| 2   | F usage                                                                   | ledger invariants 5, 7, 9, 10 on a generated ledger                                                                                 |
| 3   | D provider-net                                                            | security review sign-off; L28 AC 12 bundle check; fake server statuses for every brand shape                                        |
| 4   | B providers                                                               | contract job (mock × real) for B's procedures; canary scan                                                                          |
| 5   | C model-policy (+ agents/engine wiring)                                   | L10 AC 21/31 and agents contract cases still green; `conversations.update` returns `model.unavailable`                              |
| 6   | R-a data, mock Core, contract suite                                       | `pnpm e2e` (mock), contract job on all 27 paths, ratchet lowered                                                                    |
| 7   | R-b screens and onboarding                                                | `pnpm e2e` on mock and web e2e against a real Core with the fake provider; L26 AC 10; `e2e:electron` onboarding with fake provider  |

A, F and D have no hard dependency on each other and can swap. C can merge before B against B's
fake directory if B is late.

### 5.2 M2 exit gate

State on 2026-12-11, after the M2 closing pass (`f41c7d1` … `3ce50d3`). Each item's evidence or
the reason it is still open follows it.

- [ ] **BYOK works on its own** (ADR 0003 rule 4), shown by an Electron e2e on the fake provider
      and by the manual real smoke (L28 §5.8, M17): fresh data dir → onboarding with an API key →
      test ok → models synced (≤ 6 enabled) → `defaults.chat` set → starter team created with that
      model and `modelStatus: 'ok'`; no CLI, no subscription path touched.
      _Open (real smoke only)._ The fake-provider half is done:
      `e2e/electron/byok-onboarding.electron.ts` (`c4bc9c1`, `60abb43`) walks onboarding on a fresh
      data dir — "Connect a model" with an OpenAI key → test ok → the two catalogue models enabled →
      `defaults.chat` = the flagship → "Continue with 3 teammates" → every starter agent on that
      model with `modelStatus: 'ok'`; only an `api-key` credential exists. `byok.electron.ts`
      covers the same key on the providers screen. The real smoke (`test/smoke/providers.smoke.ts`,
      `a026537`) exists and skips without `KODA_SMOKE_<BRAND>_KEY`; it has not run with a real key.
- [x] Custom OpenAI-compatible endpoint without `/models`: the 1-token test writes exactly one
      `usage_events` row with `purpose = 'connection-test'`, `source = 'api'`, a price from the
      catalogue or `cost_micro = null` when unknown.
      _Evidence:_ `byok.electron.ts` adds the endpoint from "Add provider", drops `/models` in
      the Base URL field and runs "Test connection"; it asserts the single row, its ids,
      `calls = 1` and `cost_micro = null` (`e9f9c98`). `providers-network.contract.ts` checks the
      same row on the real leg. After the base-URL move made the key `untested`, the detail page
      hid "Test connection"; `3ce50d3` keeps the connection card for an untested key.
- [x] Contract suite green on both legs for all 27 procedures (28 with `providers.cancelPull`);
      `?seed=empty` parity with a fresh Core; behaviour cases added for the providers commands.
      _Evidence:_ `pnpm test:contract` 52 passed, 54 skipped (each skip is a real-leg case);
      `pnpm test:contract:real` 103 passed, 3 skipped (two real-only cases registered under the
      mock describe, and the PWA bundle check with no PWA build). The canary calls every
      `providers.*` path, `cancelPull` included (`1485f35`). Behaviour cases: the canary
      SCENARIOS, `providers.contract.ts`, and `providers-rules.contract.ts` (`a101f8e`):
      `removeCredential` `provider.in_use` then `force`, `provider.key_origin_changed`, a disabled
      model's `modelStatus`, fallback consent per connection, `cancelPull` → `rpc.not_found`, and
      the `secrets.list` / `secrets.reveal` shapes.
- [ ] Canary scan (I2) clean after the providers suite, the onboarding e2e and the smoke run.
      _Open (smoke run only)._ Clean after the providers suite (real leg: every data-dir file and
      the fake server's requests), after `byok.electron.ts` and after
      `byok-onboarding.electron.ts` (same scan). The smoke run needs a real key.
- [ ] Effort UI: every editor and the composer show only the model's levels; `[]` hides the
      control; a model change that rounds shows the toast and saves the effective level.
      _Open (automations only)._ The agent editors now have component tests
      (`features/agents/common/effort-editors.test.tsx`, `9bead88`): `ModelSection`, `StepBrain`
      and `HomeSettingsTab` each show exactly the model's levels, no slider for `[]`, and on a
      rounding change toast once and save the effective level (L04 AC 7). The composer
      `ModelPicker` has its own test. Automations `AdvancedFields` still has no effort control:
      an automation draft carries no effort today, and automations reach the Core at M7 (L13).
- [x] L30 §5.9 row 18 marked done with the commit; L30 §5.3 row "providers" marked done; ratchet
      below 71†.
      _Evidence:_ both rows read "M2 (done)" (`fd24335`); row 18 also names the reveal and
      `authView` (`e9f9c98`). The ratchet is 57 (`use-resource.ratchet.json`), the current count,
      enforced by `use-resource.ratchet.test.ts`; no providers reader calls `useResource` now.
- [ ] `pnpm e2e` (mock + a11y), web e2e real Core, `e2e:electron` on Linux; branch-health legs
      on macOS and Windows on the milestone commit.
      _Open._ `pnpm e2e` 145 passed (mock and a11y); `xvfb-run -a pnpm e2e:electron` 5 passed on
      Linux, twice. There is no web (browser) e2e against a real Core: the real-Core UI cases run
      in Electron. The macOS and Windows legs were not run here.
- [x] Every M2 AC of §3 has a passing test named after it.
      _Evidence:_ audited on 2026-12-11 by searching test titles for `<doc> AC <n>` over
      `src/**/*.test.ts(x)`, `test/**` and `e2e/**`: every AC listed in §3 A, B, C, D, F and R
      (L04 1–7, 9–11, 14–18, 22–25, 28–30, 32–34, 37, 38, 40–44; L21 2–8, 12, 20, 21 and
      invariants 5, 7, 9, 10; L28 5, 12, 19; L10 21, 31; L03 58; L02 41; L26 10) has at least one;
      the L06 `conversations.update` `model.unavailable` row is in `model-check.test.ts`. L26 AC 10
      on a real Core is the Electron onboarding case (`60abb43`: 401 → invalid, no answer → error
      with Retry, nothing stored). Not audited by number: the L30 store-migration ACs of row 18
      (the row is done and its ratchet test passes). Several ACs are split by milestone (§5.3); the
      tests cover the M2 half only.
- [x] Every `m2-verify` marker (§5.4) has a `docs/testing/verify-log.md` entry with evidence, or
      the document change that corrects the text (L28 §1, §5.9 item 7). L28 §1 lists `m2-verify`.
      _Evidence:_ `verify-log.md` § M2 has entries for items 1 and 2–8, plus the detail of item 3.
      The live vendor checks of items 4–7 still need a real key (the smoke run).
- [x] Spec edits made for every §6 decision (L04 §2/§5.3/§5.12/§6/§7, L26 §5.9, L03 §5.11 table
      row for the catalogue consumer, L21 header if `spend` moves).
      _Evidence:_ audited on 2026-12-11. Q1 L04 §2.9 `model_defaults`; Q2 §5.8 `chat`/`coding`
      `ID | null`; Q3 L26 §5.9 row 2 (`addCredential` on the seeded row, R101); Q4 §5.3 committed
      snapshot and `pnpm catalogue:update`; Q5 §7 cites L03 §5.11; Q6 L03 §5.11 `catalogue` row;
      Q7 §8 says M2 parses on the Core thread until the worker entry exists; Q8 §7
      `HTTPS_PROXY`/`NO_PROXY`; Q9 §6 `provider.limit_reached`; Q10 `subscription_unsupported`
      until M6; Q11 §3 `removeConnection` `{ ok, unpinnedAgents }`; Q13, Q20, Q21 RECONCILIATION
      R102; Q15 §5.5 `/api/v1/key`; Q16 §5.12 discovery interval "fixed"; Q17 the derived
      `vault.locked` / `secret.not_found` status. `spend` did not move (L21 header still says M3).
- [x] Owed items of `m1-integration-owed.md` listed in §5.5 are closed or re-filed.
      _Evidence:_ audited on 2026-12-11. P4: providers emit on the domain bus
      (`provider.connected`, `provider.disconnected`, `providers/context.ts`). P2: the providers
      canary runs on the real Core through the interceptor. P1: the idempotency row is written in
      the command's transaction by the writer's before-commit hook (`core/db/sqlite.ts`,
      `core/api/idempotency.ts`). R1: `__KODA_TEST_HOOKS__` (`vite.shared.ts`). R2:
      `services/profile.ts` replaces `session.user`. L02 AC 2 (read workers) stays open, not needed
      by M2 (§6 Q7).

### 5.3 Explicitly deferred to M3+

- **L04**: `cli` credentials, `providers.subscriptionOptions`, CLI usage windows and plan names
  from runtimes (ACs 19, 20, 21; M6); everything executed inside a run — fallback chain, hops,
  cool-downs, retry loops, mid-stream retry, held runs, `model.fallback*` and
  `model.effort_adjusted` notices (ACs 8, 12, 13, 26, 27, 39, 42 ledger half; M3), the run-side
  halves of 10, 11, 28, 34, 38, 40, 41, 44 (M3; `delegate` M7); AC 31 (needs L22 `sync_jobs`, M3);
  AC 22 inbox item (L25 producers, M7); host bundles ACs 35, 36 (M10); `provider_credentials.host_id`
  (M10).
- **L21**: `usage.today` (M3), `spend` and the per-run attribution columns filled by the engine
  (M3), CLI rows and `usage_cumulative` writers (ACs 9, 10; M6), reports, projection, alert rules,
  retention and time-zone rebuild (ACs 11, 13, 15–19, 22, 23, 25, 26, 31, 33; M8), mirroring (ACs
  24, 27–30, 32; M10); AC 1 full enumeration grows with each milestone's call sites.
- **L26**: "Use my subscription" in onboarding (M6).
- **L10**: AC 31 approval half (M3).
- **L28**: `test.*` RPC procedures (M3).

### 5.4 `m2-verify` markers

Each is written into the owning L-doc line at the freeze and checked before close:

1. models.dev `api.json` shape: provider map, per-model `cost` (`input`, `output`, `cache_read`,
   `cache_write`, tier keys such as `context_over_200k`), `limit.context`/`output`, `modalities`,
   `tool_call`, `reasoning`, `reasoning_options`, `release_date`, `knowledge`, `open_weights`
   (L04 §5.3; package A's Zod schema).
2. AI SDK 7 package names and pinned versions of §2.6, and that each provider factory accepts a
   custom `fetch` (package D).

   Verified at the freeze (2026-12-11, `pnpm view <name> dist-tags.latest`, exact pins in
   `package.json`, all Apache-2.0; every `@ai-sdk/*` package resolves `@ai-sdk/provider` 4.0.40
   and `@ai-sdk/provider-utils` 5.0.91, and each factory's settings type has `fetch`):

   | Package                       | Pinned    | Role                                              |
   | ----------------------------- | --------- | ------------------------------------------------- |
   | `ai`                          | `7.1.4`   | core; `MockLanguageModelV4` from `ai/test`        |
   | `@ai-sdk/anthropic`           | `4.0.119` | Anthropic                                         |
   | `@ai-sdk/openai`              | `4.0.133` | OpenAI                                            |
   | `@ai-sdk/google`              | `4.0.138` | Google                                            |
   | `@ai-sdk/xai`                 | `5.0.61`  | xAI                                               |
   | `@ai-sdk/mistral`             | `4.0.98`  | Mistral                                           |
   | `@ai-sdk/deepseek`            | `3.0.97`  | DeepSeek (exists for v7)                          |
   | `@ai-sdk/openai-compatible`   | `3.0.104` | custom endpoints, LM Studio, Ollama (provisional) |
   | `@openrouter/ai-sdk-provider` | `3.1.0`   | OpenRouter (`usage.cost`)                         |

   `ollama-ai-provider-v2` is **not** installed: whether Ollama's OpenAI-compatible endpoint
   carries `think` is item 7, decided by package D with evidence (§6 Q14). Still open for this
   item: the runtime check that each factory's `fetch` is the one called (package D's test).

3. The exact `providerOptions` keys per family under AI SDK 7 (L04 §5.6 table; AC 9).
4. List endpoints, auth headers and response shapes per brand (Anthropic `GET /v1/models` with
   `x-api-key` + `anthropic-version`; Google `GET /v1beta/models` with `x-goog-api-key`; OpenAI,
   xAI, Mistral, DeepSeek `/models`), and that OpenRouter `/api/v1/models` needs no key so the
   probe must be `/api/v1/key`.
5. Error bodies that distinguish `auth_failed`, `billing`/`insufficient_quota` and rate limits,
   and the rate-limit header names of §5.10.
6. OpenRouter `usage.cost` in responses and `/api/v1/key` fields (`limit`, `usage`,
   `limit_reset`).
7. Ollama `/api/version`, `/api/tags`, `/api/show` (`capabilities`, `context_length`), `/api/pull`
   stream; LM Studio `/api/v0/models` fields; whether Ollama's OpenAI-compatible endpoint carries
   `think`.
8. AI SDK 7 usage fields for cache writes by TTL (Anthropic `cache_creation.ephemeral_5m/1h`,
   L21 §5.2 field mapping).

### 5.5 M1 owed items M2 picks up

From `docs/plan/m1-integration-owed.md`: the domain bus (P4: bus events not emitted) is needed by
M2 producers (§2.3); the canary scan rerun **through the interceptor** (P2) becomes part of the
providers canary; P1's "db writer before-commit hook so the idempotency row is in the command's
tx" matters for `addCredential` (claiming a form must not be replayed outside its transaction);
the `KODA_TARGET`/build-constant work (R1) is extended with `KODA_TEST_HOOKS`; R2's note
"`session.user` still used by providers" closes with the store migration. L02 AC 2 (read workers)
is not needed if §6 Q7 takes the module-local worker. Items that are not M2 stay in that file.

## 6. Risks and open questions (each with a recommendation)

1. **Where `ModelDefaults` live.** L04 defines the shape but no storage; the settings registry has
   no keys for it. _Recommend_ the `model_defaults` one-row table owned by model-policy (§2.4),
   because roles need per-role `accessFor`, they name rebuildable model ids, and removal
   re-resolution must run in the connection's transaction. Edit L04 §2 (new §2.9).
2. **`chat`/`coding` before any connection.** §5.8 types them `ID`, but a fresh install has
   none. _Recommend_ `ID | null` in the contract and setting both on the first connected
   connection (first enabled flagship), with `provider.defaults_changed`. Edit §5.8.
3. **Seeded brand rows vs onboarding's `addConnection`.** A seeded "Anthropic" row makes
   `addConnection({ kind: 'catalog', brand: 'anthropic', name: 'Anthropic' })` fail
   `provider.name_taken`. _Recommend_ onboarding calls `addCredential` on the seeded row's id;
   `addConnection` `catalog` is for a second connection of a brand with its own name. Edit L26
   §5.9 row 2.
4. **Bundled snapshot "downloaded at build time".** Builds would need network and become
   irreproducible. _Recommend_ a committed snapshot refreshed by `pnpm catalogue:update` and
   validated (offline) in CI and at build. Edit L04 §5.3.
5. **SSRF guard for custom base URLs.** L04 §7 says no SSRF guard applies; L03 §5.11 still never
   exempts link-local and metadata addresses for confirmed origins. _Recommend_ the rule of §4.1
   item 5 and an L04 §7 edit citing L03 §5.11.
6. **The catalogue refresh is a Koda-initiated fetch.** _Recommend_ adding a `catalogue` row to
   L03 §5.11's consumer table (owner L04; `https` only, port 443, host `models.dev`, 0 redirects
   off-host, 5 s / 15 s, 25 MB) and implementing it in provider-net's funnel (the general
   `net.guardedFetch` is still M3/M4).
7. **Parsing in a worker (L04 §8) without L02 read workers.** _Recommend_ a module-local
   `worker_threads` worker in `core/catalogue` for parse and merge (inputs: gz bytes; output:
   validated entries); the Core thread swaps a pointer. Measure parse time of the 25 MB cap on the
   reference machine (L27).
8. **Corporate proxies.** Nothing in L04 covers `HTTPS_PROXY`. _Recommend_ honouring
   `HTTPS_PROXY`/`NO_PROXY` in the funnel with the L03 §5.11 CONNECT-to-checked-IP method, and
   saying so in L04 §7.
9. **No code for §5.12 limits** (64 connections, 8 credentials, 200 enabled models).
   _Recommend_ `provider.limit_reached` with `params.limit`. Edit L04 §6.
10. **`addConnection({ kind: 'acp' })` in M2.** _Recommend_ freezing the final input shape and
    refusing `acp` with `provider.subscription_unsupported` until M6.
11. **`removeConnection` output.** §3 says `{ ok }`, but `force` "re-points" agents. _Recommend_
    `{ ok, unpinnedAgents }` like `removeCredential`, with agents whose model was on the removed
    connection getting `modelStatus: 'missing'` (their model ids are kept; no silent re-point to
    another provider, consistent with §7's billing boundary). Edit §3 and §5.8.
12. **`fake` brand gating** in a contracts schema that cannot read build constants. _Recommend_
    the two-schema approach of §2.1.
13. **Row MAC coverage.** L10 covers `agents.fallback_allow_crossing`, but L03 §5.14 lists neither
    `model_defaults.fallback_allow_crossing` nor `provider_credentials.rotate_on_limit`, both
    consents of the same kind. _Recommend_ adding them to `COVERED_ROWS` at M3 and writing them
    `unsigned` until then; record in RECONCILIATION.
14. **Ollama adapter.** Community package vs openai-compatible; decide on `m2-verify` item 7.
15. **OpenRouter probe.** Its model list is public; a 200 there proves nothing about the key.
    _Recommend_ `GET /api/v1/key` as the probe (also feeds the `credits` window). Edit §5.5.
16. **Local discovery interval** (§5.12, 15–600 s) has no setting key. _Recommend_ a fixed 60 s
    driven by the renderer while `/providers` is visible, plus boot and on-demand probes; edit the
    §5.12 row to "fixed".
17. **Vault locked or provider secret orphaned.** The `Provider` view has no "needs attention"
    field. _Recommend_ deriving credential `status: 'error'` with `lastError` `vault.locked` /
    `secret.not_found` in the view without writing the row, and publishing `providers` on vault
    unlock (L03 AC 58).
18. **`providers.test` from a device** is `remote-with-approval`, which is `rpc.forbidden` until
    M3. Acceptable; onboarding runs at the desktop.
19. **AC 29 and AC 32 need `cli` rows** that M2 cannot create. Tested on seeded rows; their UI
    path lands at M6.
20. **Time zone at insert and price-rule start.** `local_bucket` needs a zone-aware clock;
    _recommend_ `Clock.zone()` on `FakeClock`/`realClock` (coordinator, kernel). The first price
    rule of each key gets `effective_from = 0` so no call after install is unpriced by clock skew.
21. **Secret ownership.** _Recommend_ `ownerKind 'provider'`, `ownerId` = `crd_…`, so removing a
    credential deletes exactly its secret and removing a connection deletes each credential's.
22. **Widening `ReasoningEffort`** in the freeze breaks exhaustive `Record<ReasoningEffort,…>`
    maps in the renderer. The freeze commit adds the three labels (§2.1) so `pnpm check` stays
    green; R adapts the controls.
23. **Real contract leg needs a test-hooks build** and the dev-attach principal must be allowed to
    call the local-only `secrets.createForm`/`submitRequested`. Check the dev-attach principal
    before the freeze; if it is not `local-desktop`, the real leg seeds credentials through a
    test-only path recorded in L28.
24. **Ledger with one producer.** In M2 only the connection test writes rows, so `record` is
    proven mostly by unit tests and the smoke run; the risk is a schema surprise at M3.
    Mitigation: F's generated-ledger tests cover every purpose, source and runtime value now.
