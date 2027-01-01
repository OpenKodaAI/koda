# M2 owed (from package reports)

## F usage

- A must offer PriceRules.priceRuleAt(modelId, at) keyed by modelId; B supplies LocalModels.isLocal; D takes `_usage` as UsageRecorder
- contract: usage.recorded payload vs UsageEventInput.attribution (tighten attribution: agentId idSchema('agt'), refs max 64)
- decision accepted: unlisted tool kind adds nothing

## C model-policy

- runs with directory:null until B composed; pass B's directory to buildModelPolicy(k,{directory}); B calls hooks.onConnectionRemoved/onFirstConnected/onModelsWithdrawn(tx, ..., principal) in its transactions
- B directory must supply: connection status (L04 §4.2), source on connection and credential, models in list order
- expect M1 agents tests/contract cases with made-up model ids to break when real directory composed -> seed models
- stale comment src/contracts/rpc/agents-access.ts ("always false in M1")
- end-to-end L10 AC 21 through real Core pending

## A catalogue

- priceRules.priceRuleAt(catalogueKey, at) — F consumes by modelId: adapter needed (modelId -> catalogue key via B's directory)
- ModelDirectory from B (default noModelDirectory); CatalogueFetch from D (default rejects provider.unreachable)
- electron.vite.config worker entry for parse/merge (L04 §8); resources-directory port in CorePorts; electron-builder extraResources for resources/
- plans.json only Claude plans verified; ChatGPT/Copilot/SuperGrok prices unverified
- models.dev has no `ollama` provider (only ollama-cloud)
- AC 9 integration half (fake provider sees same body) and AC 37 sync half need B/D

## B providers (branch worktree-agent-a3481136ea02936ee)

- every vendor call unreachable until D wired (ProviderNet port: probe, listModels, discoverLocal, pull, openRouterKey; failures must be redacted KodaError)
- offers directory (connections, connection, isConnected, credentials, model, models), selection, userBaseUrls (for D allow-list), importSanitizer
- consumes CatalogueLookup.lookup(catalogueProvider, slug), onRefreshed; PriceLookup.current(catalogueKey); DefaultsHooks (C: onConnectionRemoved, onFirstConnected); PullJobs; SecretInfo (SQL adapter today); AgentModelRefs (SQL adapter today; C's agents/model-refs.ts exists)
- storage: register providers.importSanitizer in compose/storage.ts; seal.ts endpoints from it (L02 AC 41); ImportSanitizer.endpoints optional
- D: fake-server test hook; test/contract/transport.ts must pass KODA_TEST_PROVIDER_BASE to spawned Core
- stream error over dev-attach WS arrives as INTERNAL_SERVER_ERROR instead of rpc.not_found (also jobs.watch) — transport bug
- seeding brand rows writes no feed entry

## D provider-net (branch worktree-agent-a24ecce4474092452) — NOT wired in compose

- wiring needed (compose step 4): createProviderNet({clock, ids, secrets: SecretStore.resolve, redactor, usage: UsageRecorder(record), effort: catalogue.effort {resolve,native}, targets: providers ModelTargets.target(modelId), userHosts: providers.userBaseUrls -> hosts(), proxy from env HTTPS_PROXY/NO_PROXY, testBase under **KODA_TEST_HOOKS** from KODA_TEST_PROVIDER_BASE}); providerNet.close() in closeModules
- D's ProviderNet signatures differ from B's ProviderNet port (B: probe(target,{timeoutMs,fallbackSlug}), listModels(target,{timeoutMs}), pull(target, slug, onProgress, signal), openRouterKey(target); D: probe(input), listModels(conn, cred), pull(conn, slug, {onProgress, signal}), openRouterKey(conn, cred)) -> adapter in compose
- CatalogueFetch from D into A; ModelTargets not offered by B yet (needs target(modelId) built from directory + catalogue profile)
- test/contract/transport.ts must pass KODA_TEST_PROVIDER_BASE to the spawned Core; real-leg network cases
- optional codes net.egress_refused / net.ssrf_blocked (now provider.invalid_url)
- M3 note: AI SDK downloads image URLs with global fetch outside the funnel
- m2-verify live checks open: items 4,5,6(/key fields),7 (smoke run)
