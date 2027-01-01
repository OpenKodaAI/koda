# M3 owed (from package reports)

This is the original integration inventory. For current status and remaining ownership
see [the exit gate](m3-work-breakdown.md#52-exit-gate) and [the handoff](handoff.md).

## X (merged)

- contracts: TurnContextRefSchema.blobId (entities/context.ts) and turn.context.blobId (session-events.ts) use idSchema('blb') -> must be BlobIdSchema (blb_<64hex>); X bypasses in assembly/refs.ts
- compose/usage.ts: buildUsage needs late-bound estimator (context.estimator)
- assembler not wired: N builds context.assembler(ports) at step 9; ports RunsRead(N/S), AgentPrompts(agents), EnvironmentRead(G/T), ContextTools/VisibleClasses(T), ModelProfiles(catalogue), MessagesRead(S), TurnContextStore(storage), TextRedactor(secrets), Envelope(T)
- S must call accounting.assertMessageFits from sessions.send (L07 AC 26)
- AC 3/25 end-to-end on fake provider body: needs N
- R-a: mock chat.slashCommands; strings chat.slash.{clear,model,fork,plan,export,help} en/pt-BR (texts in X report)
- L07 spec notes: §5.1.1 blob JSON sections 1-11,13; §5.10 M3 command list; §6 window_exceeded when estimate > limitTokens; §11 <handoff_summary>

## G (merged)

- approval halves AC 6/18/20/22/27 -> A + P; AC 37 load/unlock + AC 53 -> M (G exports GUARDRAIL_RULES_COVERED, EGRESS_HOSTS_COVERED); AC 11 sandbox-unreadable -> P (builtInDenylist)
- wiring: ToolClassesSource from T (explain answers tool.not_found until); PolicyEnvironment kill switch (A) + sandbox (P); agentMacValid false until M (modes capped at ask); prepareCovered/rowMac throw core.internal until M -> createRule etc fail on real Core
- strings guardrails.rule.preview.{command,path,host,recipient,tool}, guardrails.detail.{tool,target,command,url,recipient} (texts in G report)
- L09 §5.7.2 and §5.18 edited by G
- flaky? src/features/agents/create/CreatePreview.test.tsx findByText timeout under load

## P (branch worktree-agent-aec4b4584d785d57d)

- eslint.config.js: add src/core/egress-proxy/**/*.ts to NETWORK_FILES, drop per-line suppressions
- Sandbox.wrap sync vs async library: wrap returns null; T must spawn via ProcessSpawner {sandboxed:true, profile}; make port async or drop wrap
- SpawnedProcess gained stdin/stdout/stderr/stop -> fakes in other packages may break
- wiring after G: sandboxFacade({feed, targets: procs.targets, state: G reader}) -> serve guardrails.setAllowUnsandboxed; G state sandbox rows from targets.rows(); EgressPolicy from G (now refuse-all), EgressApprovals from A (noop), G builtInDenylist into profile, CoveredWriter from M
- V: call registry.reapOrphans(bootId) at boot step 1
- AC 45 npm install under sandbox -> wave 2 (P2); macOS Seatbelt, ps lstart -> macos CI; AppArmor userns host manual
- Windows: no Job Object without addon; orphan tree not reaped after Core crash (residual, needs decision/addon)
- L09 §5.10/§5.11 edited by P (ack now always required to turn allowUnsandboxed on; proxy token visible in argv to same-user processes: residual)
- strings guardrails.sandbox.reason.{bwrap_missing,socat_missing,rg_missing,userns_restricted,seatbelt_failed} (texts in P report)
- settings/host-sources.ts still uses child_process directly
- load-flaky: test/lint/eslint-rules.test.ts 5s timeout; CreatePreview.test.tsx

## A wave 1 (branch worktree-agent-ae9f217f09121f591)

- guardrails/index.ts must add: export * from './approvals' './budgets' './kill-switch' './limits'
- compose: new compose/guardrails-safety.ts factory, safety: f?.safety ?? safety.facade; interim adapters (S noop, rules prepare null, covered via M, spend undefined, sandbox [] -> later P targets.rows()); A's 12 procedures then served
- compose access loaders for approvals.answer / approvals.retry -> approvals.accessRow(id) (devices cannot answer until)
- core/host/bridge-channel.ts: route shortcut.fired / tray.action to KillSwitchHost.handle; register kill-switch shortcut at boot
- guardrails.state served by A's facade (killSwitch.state()) — G did not claim it (G served 12 others) OK; sandbox rows from P
- M must call killSwitch.onVaultUnlocked(); S provides RunTransitions/ApprovalRuns/ApprovalLog/KillSwitchRuns; T ApprovalCalls/InFlightWork; L Spend; external grants in memory (AC 47 restart half needs S)
- narrow choices to review (in report): egress Retry always queues; run_stopped keeps outcome_unknown pending; locked setBudget overlay only narrowing; copyAgentDay MAC unsigned w/o ticket

## U (branch worktree-agent-a7948ab5a0f41f9be)

- SECURITY: tools/secret/agent-forms.ts writes secure_forms/secrets tables directly; move into core/secrets (submitRequested binds agent-origin values in its txn, or SecretStore.claimAgentForm) per L03 §5.4 step 4
- toolInputs.answer returns tool.input_not_pending until S sets toolInputs.sessionLog (late port)
- U added export lines to T's core/tools/index.ts; routes/tools.ts handler (T touches same file); ToolSpec/ToolRegistry.register missing in core/tools/ports.ts -> fold tools/ui/spec.ts (providerExecuted)
- no net.unreachable code (uses provider.unreachable) -> add code?
- contract gaps: MediaItem/CardItem/LinkPreview.image can't carry remote URL for click-to-load placeholder (non-allowlisted remote image dropped => FEATURE GAP vs L03 "click to load"); form block lacks target origin / requesting agent fields
- usage purpose `tool` for search fee: no fee source
- spec conflict: L03 AC 24 rpc.invalid_input vs tool.invalid_input; L08 AC 25 origin_mismatch vs secret.wrong_agent -> fix specs
- SessionPorts.forSession adapter needed (Workspace.listListeningPorts has no session arg)
- string secure_form.purpose.agent_request (en: An agent asked for a secret / pt: Um agente pediu um segredo) — key in a constant, i18n test doesn't see it
- web_fetch: turndown only, no PDF text (unpdf/defuddle at M4)

## R-a (branch worktree-agent-aa9e93b5d11e1667b, HEAD 1de9955) — e2e not rerun after last fix

- mock serves 38 0.4 paths; AgentsLiveFeed in App.tsx; legacyServices ready; R-b: delete app/activity/**, canned-replies, switch services to legacyServices, chat store on sessions.events, regenerate behaviour.list.json
- edited eslint.config.js (AC 30 block), test/lint/eslint-rules.test.ts, test/contract/m1-shapes.contract.ts, services/data/data-layer.ts

## T (branch worktree-agent-aab48a983df016382, HEAD d5fd782) — check/format not rerun; commits carry "Opus 5.5" trailer (left)

- StreamingSpawner from P at compose; covered-write narrow throws core.internal until M (VaultInfo.narrowCovered now exists in M); pipeline built by runner tools.pipeline({...})
- fixture tools registration in test builds (specFromFixture) -> V/coordinator; read_file binary -> tool.binary_file until L14; m3-verify 6 macOS not settled
- compose: createTools block + tools facade line; router tools?: ToolsFacade

## M (branch worktree-agent-a142d8f3051b907a4, HEAD e5cad13) — check not rerun

- agents + settings guardrails.* NOT registered as covered in prod (AWAITING_OWNER_SIGNING): need compose/agents.ts vault port so insert/update/duplicate/onboarding sign; settings.set of guardrails.* sign; then remove from list
- compose/storage.ts: add secrets.rowMac.sanitizer to import/restore sanitizers
- migrations: model_defaults.fallback_allow_crossing, provider_credentials.rotate_on_limit lack mac column (R102 consents covered rows at M3) -> new migration
- contract: vault.anchorRead/Write lack instanceId; row_mac.invalid.cause enum lacks inserted/deleted/replayed
- L03 AC 39 same-machine restore branch not built; koda-keychain addon absent (anchor in kernel_meta)
- string storage.import.covered_reset (en: A permission from the archive was reset to its default. / pt: Uma permissão do arquivo foi redefinida para o padrão.)
- M edited storage/seal.ts, routes/guardrails.ts, system.test.ts, main/bridge-handlers.ts, main/strings-table.ts, secrets/*

## S (branch worktree-agent-a9af31501c492a4d7, HEAD 30b2892) — "Opus 5.5" trailer

- not done: L06 AC 31, 56 (accessLoaders for conversations.switchModel, sessions.rewind in compose); AC 55 restore/import half (data.replaced code + storage hook)
- compose closeModules: engineRuns.runs.scheduler.stop(); search module: message doc kind + register runs.messageSearch; API stream registry acks for sessions.events; error catalogue: data.replaced, limit.reached; streams/waker.ts duplicate of api/waker.ts -> kernel
- string run.notice.forked_from (en: Forked from {{title}} / pt: Ramificado de {{title}})
- S must call accounting.assertMessageFits (X) ; set toolInputs.sessionLog (U)

## PROCESS

- machine OOMs (exit 137) when many agents run checks at once: run verification serially; limit parallel agents to ~4; logs in per-agent files

## Status after the wave-1 integration (coordinator delegate)

Done means wired in the real Core with a test; deferred names the package that owns the rest.

### X

- done: `TurnContextRef.blobId` / `turn.context.blobId` are `BlobIdSchema`; the assembler parses the ref (R118 contract batch).
- done: X's estimator is the ledger's (`buildUsage`, context built before usage).
- done: `sessions.send` calls `assertMessageFits` (L07 AC 26) through `EngineRunsDeps.messageFits` (`compose/m3.ts`).
- done: L07 notes (§5.1.1, §5.10, §6, `<handoff_summary>`), R123; strings `chat.slash.*`.
- deferred to N: the assembler (`context.assembler(ports)`) and AC 3/25 on the fake provider body.
- deferred to R-b: the mock's `chat.slashCommands` behaviour beyond R-a's.

### G

- done: `ToolClassesSource` = T's registry; `PolicyEnvironment` = A's kill switch, P's sandbox and targets, M's integrity cap; `agentMacValid` = M's verification of `perm_mac`; `CoveredRows` over `compose/covered.ts` (canonical from M's registry: G's lists had diverged; egress keyed by row id; deletes commit or revoke) (R120).
- done: strings `guardrails.rule.preview.*`, `guardrails.detail.*`.
- deferred to A (wave 2) and N: the approval halves of AC 6/18/20/22/27 that need the runner.

### P

- done: `src/core/egress-proxy/**` in NETWORK_FILES, suppressions removed.
- done: `guardrails.setAllowUnsandboxed` served; `guardrails.state` sandbox rows from `targets.rows()`; egress policy over G's lists (kill switch, taint/unattended → fetch-only, host rules); G's `builtInDenylist` + `guardrails.denylistExtra` in the profile; `CoveredWriter` over M (narrowing while locked → overlay, read back through M's reader).
- done: `StreamingSpawner` over P's spawner (`compose/streaming-spawner.ts`; `pty` refused, not downgraded); fakes carry `stdin/stdout/stderr/stop`.
- done: strings `guardrails.sandbox.reason.*`.
- deferred to A (wave 2) / N: the `egress` approval raise needs the runner's step id (blocked hosts are refused until then).
- deferred to V: `registry.reapOrphans(bootId)` at boot step 1.
- deferred to P2: AC 45 under bwrap; macOS Seatbelt and `ps lstart` on macOS CI.
- deferred to M11 (release hardening): Windows Job Objects (no addon); orphan trees after a Core crash are not reaped on Windows (L08 §7, L09 §7, R124).
- not changed: `Sandbox.wrap` stays the frozen sync port returning `null`; every sandboxed spawn goes through `ProcessSpawner { sandboxed: true, profile }`. `settings/host-sources.ts` still uses `child_process` (M1 exemption kept).

### A (wave 1)

- done: `compose/guardrails-safety.ts`: approvals, budgets, limits and kill switch over S's transitions and log, G's rules ("Always allow" through `rules.prepareCreate`), M's protocol (the kill switch's `guardrail_state` written by the protocol from announced values), P's sandbox rows, M's integrity block; all 12 procedures served.
- done: access loaders `approvals.answer` / `retry` / `continueWithout`; `killSwitch.onVaultUnlocked()` on every unlock; the global shortcut registered at boot; `shortcut.fired` / `tray.action` routed by `core/host/bridge-channel.ts` (`Core.hostMessage`).
- interim until N: `ApprovalCalls` reads `tool_calls` and settles nothing (native Retry answers `approval.not_expired`, fail closed); `InFlightWork.abortAll` kills T's background jobs.
- done by L (wave 2): `Spend` is `usage/spend.ts` over `usage_hourly` and the raw run rows (`compose.ts` passes it to `buildM3`, `guardrails-safety.ts` to budgets); the tray's counts are `core/status/activity.ts`, pushed as `tray.setState` on run changes and read by `system.activity`.
- deferred to A wave 2: producers, needs-you.

### U

- done (security): agent-origin Secure Forms moved into `core/secrets`; the submit binds in its own transaction (R117); static test of table ownership.
- done: `toolInputs.sessionLog` = S's log; `MessageLookup` over S's messages (exposed for the runner).
- done: `net.unreachable` catalogued and used by the guarded fetch (R121).
- done: remote images not loaded are kept as click-to-load placeholders; the form block carries `targetOrigin`, `requestingAgentId` (R118); spec conflicts L03 AC 24 / L08 AC 25 fixed (R123); string `secure_form.purpose.agent_request`.
- deferred to N: registering U's specs in T's registry (U's `ToolCtx` needs `rootRunId`, `conversationId`, `unattended`, `local`, `taint`, `showBlock`, and `AvailabilityCtx` model caps, which the runner supplies); `SessionPorts.forSession`.
- deferred to R-b: the renderer's click-to-load placeholder UI (`media.allowOnce` / `addHost` are L03 procedures not in 0.4).
- open (m3-verify item 4): no fee source for provider-native search; no ledger row of purpose `tool`.

### R-a

- merged as delivered; R-b items unchanged (delete `app/activity/**`, canned replies, chat store on `sessions.events`, regenerate `behaviour.list.json`).

### T

- done: covered writes of `tool_definitions` over M (narrowing while locked → overlay, read back by `overlay()`); `StreamingSpawner` from P (for the runner's scopes).
- deferred to N / V: the pipeline (`tools.pipeline(ports)`), fixture tool registration in test builds.

### M

- done: `agents` writers (insert, update, duplicate, onboarding) and `settings.set` of workspace `guardrails.*` sign; both registered; migration `20261221000700_providers_row_mac` adds `mac` to `model_defaults` and `provider_credentials`, whose consents are registered and signed after their write (R120); `AWAITING_OWNER_SIGNING` is empty.
- done: M's covered sanitizer in the storage import/restore sanitizers; `vault.anchorRead/Write` carry `instanceId` (R122); `row_mac.invalid.cause` gains `inserted`/`deleted`/`replayed` (R119); string `storage.import.covered_reset`.
- deferred to M11 / L29: the `koda-keychain` addon; L03 AC 39 same-machine restore branch.

### S

- done: access loader for `conversations.switchModel` (L06 AC 31); `sessions.rewind`'s `accessFor` reads the input only, so it needs no loader (AC 56 holds through the contract's rule); `closeModules` stops the scheduler; the waker is one kernel file; `data.replaced` and `limit.reached` catalogued; string `run.notice.forked_from`; S's kill switch is A's, its taint seed is G's.
- deferred to V: L06 AC 55 restore/import half (runs cancelled `data.replaced` by the storage sealing hook).
- deferred to S2: the `message` search kind (the search module's `search_docs` kinds and a `messages` feed collection; `runs.messageSearch` is ready but unregistered).
- deferred (unclear owner, S2 or coordinator): stream-registry acks for `sessions.events`.

### R-b

- done: chat store on `messages.list` + `sessions.events` (one batch per frame), the run commands, the queue, the run banner (paused, held, interrupted, queue paused), the pending card over `approvals.*` and `toolInputs.answer`, Secure Forms with target origin and asking agent, status bar on `status.watch` / `usage.today` / `needsYou.list`, the kill-switch item, `agents.live` as the only writer of live moods; `services` is `legacyServices`; `app/activity` and `canned-replies.ts` are deleted; `behaviour.list.json` regenerated with a scenario per command.
- needs a contract addition (click-to-load images): `media.allowOnce({ url }) → { token }` and `media.addHost({ host })` (L03 §3), plus the `koda-img://proxy/<b64>?t=<token>` serving in main. The placeholder is rendered; its two actions are disabled until then.
- not done: the Electron chat scenario (`e2e/electron/chat.electron.ts`): no reply on the real Core until N's runner; `messages.search` behind the header search (still searches the loaded messages); the version switcher of `messages.versions`; `status.syncNow` and `status.openPort` (M8) are not in the contract, so Sync now and Open port show "Coming soon" on a real Core.
- exceptions to "keep every control" (the first answer wins in the Core): no Undo on an answered decision or approval, no Edit of a sent form, no Undo after Stop in the Agents popover. **Restored in R-c** (below).

### R-c

- done: Undo after answering a decision, approval or form (chat blocks, pending card, inbox) and Edit of a just-sent form as a deferred commit (`shared/lib/deferred-answers.ts`: held for the 5-second window, flushed on navigation, on the next send and on `pagehide`; an approval that expired or was answered elsewhere drops the held answer; Secure Forms, forms with a secret and the kill switch are never held); Undo after Stop is `runs.retry`; every screen still on `services.*` shows "Coming soon" on the desktop build (`isUnavailable`, `ComingSoon` in the design system, one table test); the web status bar counts the demo's idle workers again (ambient runs of the mock Core); the mock Core serves `conversations.fork` and `sessions.rewind` (Fork and Rewind in the web build's message menu); the header search is `messages.search`; `status.setFocus` on route change.
- not done: a version switcher for `messages.versions` (the finished UI has none; not invented); the click-to-load image actions stay disabled until `media.allowOnce` / `addHost` exist.

### Process

- flaky under load: `CreatePreview.test.tsx` waits up to 15 s for the mock's models; `test/lint/eslint-rules.test.ts` allows 60 s per case. Assertions unchanged.
