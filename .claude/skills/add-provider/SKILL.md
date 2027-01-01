---
name: add-provider
description: Add a model provider brand or connection kind per L04 - brand lists in contracts and renderer, catalogue mapping, connection test, model sync, error mapping, vendor-terms check and tests. Use when Koda must reach a new LLM vendor, local server or OpenAI-compatible preset.
---

# Add a provider

Spec: `docs/spec/logic/L04-providers-models.md` (connection kinds §5.1, credentials §5.2,
catalogue §5.3, model sync §5.4, connection test §5.5, local discovery §5.7, retry §5.10, errors §6,
security §7, view mapping §9, criteria §10). Runtimes that drive CLIs are L05; secrets are L03.
Vendor terms: `docs/adr/0003-vendor-terms.md` (e.g. Google is API-key only).

## 0. Status of the code

There is **no `src/core/providers/` module yet**: no tables, adapters, catalogue or
`providers.*` procedures. The Providers screen runs on mock data (`src/renderer/src/mocks/providers.ts`
through `services.providers`, store `src/renderer/src/features/providers/store.ts`). If you are
building the module, start with `add-core-module`, `db-migration` (L04 §2 tables) and
`add-rpc-endpoint` (L04 §3); this skill covers what a new brand needs on top.

## 1. Decide what you are adding

Pick the row of L04 §5.1:

| Kind      | Goes through                                          | Model list                |
| --------- | ----------------------------------------------------- | ------------------------- |
| `api-key` | native runtime, AI SDK provider package               | `GET /models` ∩ catalogue |
| `cli`     | external runtime (L05), the CLI's own login           | the CLI (L05 §5.6)        |
| `local`   | native runtime, Ollama or `@ai-sdk/openai-compatible` | server API (§5.7)         |
| `custom`  | native runtime, `@ai-sdk/openai-compatible`           | `GET {baseUrl}/models`    |

Check the vendor's terms first (ADR 0003): a `cli`/subscription credential is offered only where
third-party use of the login is allowed. If the brand is not in L04 §5.1 and §5.3, update L04 in
the same change (spec first, AGENTS.md rule 1).

## 2. Coordinator-owned pieces (ask, do not edit during parallel work)

- `ProviderBrand` union in `src/contracts/views/platform.ts`.
- New `provider.*` error codes in `src/contracts/errors.ts` (L04 §6 is their catalogue entry).
- A new AI SDK provider package in `package.json` / lockfile.

## 3. Core side (in `src/core/providers/`)

1. **Brand map.** Add the brand → models.dev provider id (L04 §5.3) so the bundled snapshot and
   refresh keep its models; models absent from the catalogue get the `inferred` profile (§5.4
   step 2).
2. **Adapter.** Build the AI SDK model for the brand; attach the key from the vault only for the
   connection's own host, never follow a redirect to another host with it (§7). Provider-specific
   schema adaptation of tool inputs happens here (L08 §5.1).
3. **Effort mapping.** Map `EffortLevel` to the vendor's native option for each model family
   (§5.6); criterion 9 asserts the exact `providerOptions`.
4. **Connection test** (§5.5): the brand's free probe (`GET /models` or equivalent); 20 s timeout;
   `latencyMs` = time to headers; never throws, returns `{ ok: false, error }`.
5. **Model listing** for sync (§5.4): 15 s timeout, max 2,000 models, parse the body with Zod
   (rule 5), first-connect enable rule.
6. **Error mapping** (§6): map the vendor's HTTP status and error bodies to `provider.auth_failed`,
   `billing`, `rate_limited`, `overloaded`, `model_unavailable`, `context_overflow`,
   `content_filtered`, `bad_response`; honour its retry hints (§5.10). Redact bodies before
   storing them (L03); never log a key.
7. **Usage windows**: only numbers the vendor actually reports; anything else stays `unknown`
   (§5.11, AGENTS.md rule 12).

## 4. Renderer side

- `src/renderer/src/features/providers/lib/catalog.ts`: `defaultBaseUrl` and
  `supportsSubscription` (L04 §5.1 widens the latter to `anthropic | openai | xai | copilot`).
- Brand label, logo and colour: `src/renderer/src/design-system/brands/` (`labels.ts`,
  `marks.ts`, `color.ts`).
- Description string `providers:brand.<brand>.description` in both
  `features/providers/i18n/en.json` and `pt-BR.json` (§9).
- Moving the Providers store from mock to Core data is the `wire-feature-store` skill (L30 §5.3
  row `providers.*`, milestone M2).

## 5. Tests

- Against a fake HTTP server (no network): 401 → `provider.auth_failed` and credential `error`;
  200 → `ok` with model count (criterion 2); 503 leaves status unchanged (criterion 3).
- Sync fixture with known and unknown slugs → `catalogue` vs `inferred` profiles; a second sync
  emits no change (criterion 4).
- Effort mapping per family (criterion 9); no key bytes in RPC traffic or logs (criterion 1).
- Runs use the deterministic fake model (L28), never a real vendor.

`pnpm check`; `pnpm e2e` if the renderer changed.
