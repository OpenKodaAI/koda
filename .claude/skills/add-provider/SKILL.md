---
name: add-provider
description: Add a model provider brand or connection kind per L04 - brand lists in contracts and renderer, catalogue mapping, connection test, model sync, error mapping, vendor-terms check and tests. Use when Koda must reach a new LLM vendor, local server or OpenAI-compatible preset.
---

# Add a provider

Spec: `docs/spec/logic/L04-providers-models.md` (connection kinds §5.1, credentials §5.2,
catalogue §5.3, model sync §5.4, connection test §5.5, local discovery §5.7, retry §5.10, errors §6,
security §7, view mapping §9, criteria §10). Runtimes that drive CLIs are L05; secrets are L03.
Vendor terms: `docs/adr/0003-vendor-terms.md`, with sources in `docs/research/runtimes/vendor-clis.md`
(e.g. Google's plan works only through the Antigravity CLI). Programs of vendors: ADR 0215.

## 0. Status of the code

Everything exists: `src/core/providers` (connections, sync), `src/core/catalogue` (models.dev),
`src/core/provider-net` (probe and the AI SDK models) and `src/core/runtimes` (CLIs). A new brand is mostly a
row in a table. The brands are `src/contracts/providers/brands.ts` and the programs of vendors
`src/contracts/providers/agent-clis.ts` with `resources/runtimes.json`.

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

### A program of a vendor (`cli` over ACP)

1. Read the vendor's pages: may another program start it, and with which command? Note the address and the date
   in `docs/research/runtimes/vendor-clis.md`.
2. Run the real program in an empty home folder with a fake model. Find the mode in which it **asks** before it
   changes a file and before it runs a command. Without one it stays under "Add ACP agent".
3. Add the row to `AGENT_CLIS` and to `resources/runtimes.json` (`args`, `login`, `installCommand`, `session`), the
   folder of its installer to `install/places.ts`, and its switch to `contracts/settings/engine.ts`. The
   database checks only the form of a kind, so there is no migration.
4. Record its answers in `test/fixtures/vendor-cli.ts`; `install/vendor-clis.test.ts` and `adapters/acp-vendors.test.ts`
   run over every row.
5. Add `runtime.name.<kind>` and `runtime.risks.<kind>` in both languages. Say what it does without asking.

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

- `src/renderer/src/features/providers/lib/key-pages.ts`: the page where a key is made, and `key-owner.ts` when its
  keys have a shape of their own. The rest comes from `BRANDS`.
- Brand label, logo and colour: `src/renderer/src/design-system/brands/` (`labels.ts`,
  `marks.ts` or `shell-marks.ts`, `color.ts`). Never draw a logo.
- Description string `providers:providerDescriptions.<brand>` in both
  `features/providers/i18n/en.json` and `pt-BR.json` (§9).
- A fixture in `src/renderer/src/mocks/providers.ts` for the mock Core, with real names and limits.

## 5. Tests

- Against a fake HTTP server (no network): 401 → `provider.auth_failed` and credential `error`;
  200 → `ok` with model count (criterion 2); 503 leaves status unchanged (criterion 3).
- Sync fixture with known and unknown slugs → `catalogue` vs `inferred` profiles; a second sync
  emits no change (criterion 4).
- Effort mapping per family (criterion 9); no key bytes in RPC traffic or logs (criterion 1).
- Runs use the deterministic fake model (L28), never a real vendor.

`pnpm check`; `pnpm e2e` if the renderer changed.
