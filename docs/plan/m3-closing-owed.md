# M3 closing: raw notes from every package report (coordinator)

This is the original integration inventory. For current status and remaining ownership
see [the exit gate](m3-work-breakdown.md#52-exit-gate) and [the handoff](handoff.md).

Every line ends with its status after the closing pass (**→ done**, **→ open (milestone)**,
re-filed, or renderer-owned for R-c), verified against the code at the closing HEAD.

## X (merged)

- contracts: TurnContextRefSchema.blobId (entities/context.ts) and turn.context.blobId (session-events.ts) use idSchema('blb') -> must be BlobIdSchema (blb_<64hex>); X bypasses in assembly/refs.ts **→ done (R118: `BlobIdSchema`, m3-integration-owed X)**
- compose/usage.ts: buildUsage needs late-bound estimator (context.estimator) **→ done (ledger estimator, m3-integration-owed X)**
- assembler not wired: N builds context.assembler(ports) at step 9; ports RunsRead(N/S), AgentPrompts(agents), EnvironmentRead(G/T), ContextTools/VisibleClasses(T), ModelProfiles(catalogue), MessagesRead(S), TurnContextStore(storage), TextRedactor(secrets), Envelope(T) **→ done (N: `context.assembler(ports)` built in `compose/runner.ts`)**
- S must call accounting.assertMessageFits from sessions.send (L07 AC 26) **→ done (`EngineRunsDeps.messageFits`)**
- AC 3/25 end-to-end on fake provider body: needs N **→ done (N; L07 AC 25 tests in `provider-net` and compose)**
- R-a: mock chat.slashCommands; strings chat.slash.{clear,model,fork,plan,export,help} en/pt-BR (texts in X report) **→ done (strings `chat.slash.*`; mock `chat.slashCommands` served)**
- L07 spec notes: §5.1.1 blob JSON sections 1-11,13; §5.10 M3 command list; §6 window_exceeded when estimate > limitTokens; §11 <handoff_summary> **→ done (R123)**

## G (merged)

- approval halves AC 6/18/20/22/27 -> A + P; AC 37 load/unlock + AC 53 -> M (G exports GUARDRAIL_RULES_COVERED, EGRESS_HOSTS_COVERED); AC 11 sandbox-unreadable -> P (builtInDenylist) **→ done for M3 (A + N2 approval path; AC 18 is M10 device answers)**
- wiring: ToolClassesSource from T (explain answers tool.not_found until); PolicyEnvironment kill switch (A) + sandbox (P); agentMacValid false until M (modes capped at ask); prepareCovered/rowMac throw core.internal until M -> createRule etc fail on real Core **→ done (m3-integration-owed G)**
- strings guardrails.rule.preview.{command,path,host,recipient,tool}, guardrails.detail.{tool,target,command,url,recipient} (texts in G report) **→ done**
- L09 §5.7.2 and §5.18 edited by G **→ done (recorded)**
- flaky? src/features/agents/create/CreatePreview.test.tsx findByText timeout under load **→ done (15 s wait, m3-integration-owed Process); renderer-owned**

## P (branch worktree-agent-aec4b4584d785d57d)

- eslint.config.js: add src/core/egress-proxy/**/*.ts to NETWORK_FILES, drop per-line suppressions **→ done**
- Sandbox.wrap sync vs async library: wrap returns null; T must spawn via ProcessSpawner {sandboxed:true, profile}; make port async or drop wrap **→ done (decision: `wrap` returns null, every sandboxed spawn goes through `ProcessSpawner`)**
- SpawnedProcess gained stdin/stdout/stderr/stop -> fakes in other packages may break **→ done (fakes updated)**
- wiring after G: sandboxFacade({feed, targets: procs.targets, state: G reader}) -> serve guardrails.setAllowUnsandboxed; G state sandbox rows from targets.rows(); EgressPolicy from G (now refuse-all), EgressApprovals from A (noop), G builtInDenylist into profile, CoveredWriter from M **→ done (m3-integration-owed P)**
- V: call registry.reapOrphans(bootId) at boot step 1 **→ done (`recovery/boot.ts` step 1)**
- AC 45 npm install under sandbox -> wave 2 (P2); macOS Seatbelt, ps lstart -> macos CI; AppArmor userns host manual **→ done on Linux (P2; bwrap+socat CI step); macOS Seatbelt → macOS CI leg (no milestone); AppArmor userns → manual**
- Windows: no Job Object without addon; orphan tree not reaped after Core crash (residual, needs decision/addon) **→ open (M11, R124)**
- L09 §5.10/§5.11 edited by P (ack now always required to turn allowUnsandboxed on; proxy token visible in argv to same-user processes: residual) **→ done (recorded; proxy token in argv: stated residual)**
- strings guardrails.sandbox.reason.{bwrap_missing,socat_missing,userns_restricted,seatbelt_failed} (texts in P report) **→ done**
- settings/host-sources.ts still uses child_process directly **→ kept by decision (closing): a first-boot `git config` read before the processes module exists, allow-listed env, no user input; lint exemption stays (`PROCESS_FILES`)**
- load-flaky: test/lint/eslint-rules.test.ts 5s timeout; CreatePreview.test.tsx **→ done (60 s per case)**

## A wave 1 (branch worktree-agent-ae9f217f09121f591)

- guardrails/index.ts must add: export * from './approvals' './budgets' './kill-switch' './limits' **→ done**
- compose: new compose/guardrails-safety.ts factory, safety: f?.safety ?? safety.facade; interim adapters (S noop, rules prepare null, covered via M, spend undefined, sandbox [] -> later P targets.rows()); A's 12 procedures then served **→ done**
- compose access loaders for approvals.answer / approvals.retry -> approvals.accessRow(id) (devices cannot answer until) **→ done**
- core/host/bridge-channel.ts: route shortcut.fired / tray.action to KillSwitchHost.handle; register kill-switch shortcut at boot **→ done**
- guardrails.state served by A's facade (killSwitch.state()) — G did not claim it (G served 12 others) OK; sandbox rows from P **→ done**
- M must call killSwitch.onVaultUnlocked(); S provides RunTransitions/ApprovalRuns/ApprovalLog/KillSwitchRuns; T ApprovalCalls/InFlightWork; L Spend; external grants in memory (AC 47 restart half needs S) **→ done (S ports, T call side through N2's runner; external grants in memory: M6)**
- narrow choices to review (in report): egress Retry always queues; run_stopped keeps outcome_unknown pending; locked setBudget overlay only narrowing; copyAgentDay MAC unsigned w/o ticket **→ reviewed (adversarial M3 guardrails report, coordinator)**

## U (branch worktree-agent-a7948ab5a0f41f9be)

- SECURITY: tools/secret/agent-forms.ts writes secure_forms/secrets tables directly; move into core/secrets (submitRequested binds agent-origin values in its txn, or SecretStore.claimAgentForm) per L03 §5.4 step 4 **→ done (R117)**
- toolInputs.answer returns tool.input_not_pending until S sets toolInputs.sessionLog (late port) **→ done**
- U added export lines to T's core/tools/index.ts; routes/tools.ts handler (T touches same file); ToolSpec/ToolRegistry.register missing in core/tools/ports.ts -> fold tools/ui/spec.ts (providerExecuted) **→ done (N registered U's specs, `registerUiTools`)**
- no net.unreachable code (uses provider.unreachable) -> add code? **→ done (R121)**
- contract gaps: MediaItem/CardItem/LinkPreview.image can't carry remote URL for click-to-load placeholder (non-allowlisted remote image dropped => FEATURE GAP vs L03 "click to load"); form block lacks target origin / requesting agent fields **→ done (R118 placeholders; closing: `media.allowOnce`/`media.addHost` + `koda-img`, R129); renderer buttons → R-c follow-up**
- usage purpose `tool` for search fee: no fee source **→ open (M4, with provider-native search: no fee source until `web_search` is exposed)**
- spec conflict: L03 AC 24 rpc.invalid_input vs tool.invalid_input; L08 AC 25 origin_mismatch vs secret.wrong_agent -> fix specs **→ done (R123)**
- SessionPorts.forSession adapter needed (Workspace.listListeningPorts has no session arg) **→ done (`compose/runner-web.ts`)**
- string secure_form.purpose.agent_request (en: An agent asked for a secret / pt: Um agente pediu um segredo) — key in a constant, i18n test doesn't see it **→ done**
- web_fetch: turndown only, no PDF text (unpdf/defuddle at M4) **→ open (M4: unpdf/defuddle)**

## R-a (branch worktree-agent-aa9e93b5d11e1667b, HEAD 1de9955) — e2e not rerun after last fix

- mock serves 38 0.4 paths; AgentsLiveFeed in App.tsx; legacyServices ready; R-b: delete app/activity/**, canned-replies, switch services to legacyServices, chat store on sessions.events, regenerate behaviour.list.json **→ done (R-b, R-c)**
- edited eslint.config.js (AC 30 block), test/lint/eslint-rules.test.ts, test/contract/m1-shapes.contract.ts, services/data/data-layer.ts **→ done (recorded)**

## T (branch worktree-agent-aab48a983df016382, HEAD d5fd782) — check/format not rerun; commits carry "Opus 5.5" trailer (left)

- StreamingSpawner from P at compose; covered-write narrow throws core.internal until M (VaultInfo.narrowCovered now exists in M); pipeline built by runner tools.pipeline({...}) **→ done**
- fixture tools registration in test builds (specFromFixture) -> V/coordinator; read_file binary -> tool.binary_file until L14; m3-verify 6 macOS not settled **→ done (R125); `read_file` binary → L14 (M4); m3-verify 6 macOS → macOS CI leg**
- compose: createTools block + tools facade line; router tools?: ToolsFacade **→ done**

## M (branch worktree-agent-a142d8f3051b907a4, HEAD e5cad13) — check not rerun

- agents + settings guardrails.* NOT registered as covered in prod (AWAITING_OWNER_SIGNING): need compose/agents.ts vault port so insert/update/duplicate/onboarding sign; settings.set of guardrails.* sign; then remove from list **→ done (m3-integration-owed M)**
- compose/storage.ts: add secrets.rowMac.sanitizer to import/restore sanitizers **→ done**
- migrations: model_defaults.fallback_allow_crossing, provider_credentials.rotate_on_limit lack mac column (R102 consents covered rows at M3) -> new migration **→ done (`20261221000700_providers_row_mac`)**
- contract: vault.anchorRead/Write lack instanceId; row_mac.invalid.cause enum lacks inserted/deleted/replayed **→ done (R119, R122)**
- L03 AC 39 same-machine restore branch not built; koda-keychain addon absent (anchor in kernel_meta) **→ open (M11 / L29: `koda-keychain` addon and the same-machine restore branch)**
- string storage.import.covered_reset (en: A permission from the archive was reset to its default. / pt: Uma permissão do arquivo foi redefinida para o padrão.) **→ done**
- M edited storage/seal.ts, routes/guardrails.ts, system.test.ts, main/bridge-handlers.ts, main/strings-table.ts, secrets/* **→ done (recorded)**

## S (branch worktree-agent-a9af31501c492a4d7, HEAD 30b2892) — "Opus 5.5" trailer

- not done: L06 AC 31, 56 (accessLoaders for conversations.switchModel, sessions.rewind in compose); AC 55 restore/import half (data.replaced code + storage hook) **→ done (AC 31 access loader; AC 56 access half tested in `rpc/sessions-meta.test.ts`, device approvals M10; AC 55 restore half via `storage/seal-work.ts` `data.replaced`)**
- compose closeModules: engineRuns.runs.scheduler.stop(); search module: message doc kind + register runs.messageSearch; API stream registry acks for sessions.events; error catalogue: data.replaced, limit.reached; streams/waker.ts duplicate of api/waker.ts -> kernel **→ done (scheduler stop; message search kind registered; `streams.ack` for `sessions.events` in `engine/streams/cursor-positions.ts`; codes catalogued; one waker)**
- string run.notice.forked_from (en: Forked from {{title}} / pt: Ramificado de {{title}}) **→ done**
- S must call accounting.assertMessageFits (X) ; set toolInputs.sessionLog (U) **→ done**

## PROCESS

- machine OOMs (exit 137) when many agents run checks at once: run verification serially; limit parallel agents to ~4; logs in per-agent files **→ process note (followed: one heavy command at a time)**

## L (wave 2)

- waiting run activity key agent.activity.waiting lacks `title` param (S/A must supply) -> unresolved placeholder **→ done (`engine/runs/live.ts` passes `title`)**
- swap needsYou source in compose/live.ts to A2's needsYou.count; confirm notificationsUnread = inbox.counts().all per L25 **→ done in effect: `live.ts` reads `count(*) from needs_you`, the same query as A2's `needsYou.count`; `notificationsUnread = inbox.counts().all`**
- mock: usage.today billedMicro null on empty day (real = 0); mock agents.live sends no initial item per agent -> align mock **→ renderer-owned (R-c)**
- L06 AC 32 CPU half -> with N; pt-BR of agent.activity.* / agent.feed.* not checked **→ At the first pass only the latency half ran on the fake clock. The [six later CPU measurements](../testing/verify-log.md#l06-ac-32-cpu-diagnostic) include one Linux run above the limit. M11 owns the reference check. The `agent.activity.*` translations are present.**

## S2/X2 (wave 2, branch worktree-agent-a9aa02e242053a715)

- test:contract:real not run on its additions **→ done (closing ran `test:contract:real`)**
- file tools do not call CheckpointStore.recordPreimage/recordAfter; preimage blobs need a blob ref owner -> N (asked) / closing **→ done (N2: preimage checkpoints, L06 AC 21/22 preimage tests)**
- SearchHit has no snippet field (travels in subtitle {raw}) -> possible contract addition **→ open (M4: a `message` hit kind with `snippet` is a contract addition when message hits leave their conversation; today the snippet travels in `subtitle`)**
- mark S2 items done in m3-integration-owed.md **→ done**

## A2 (wave 2, branch worktree-agent-a6de3c1ec9e1bd20f)

- test:contract:real not run; L25 AC 28 not covered (runtime kind not exposed to inbox consumers); nothing writes approvals.inbox_item_id; form item lacks title **→ `test:contract:real` run at closing; L25 AC 28 native half (Retry, Continue, Stop) covered by the approval-expired producer; external-runtime half → M6. `approvals.inbox_item_id`: nothing reads or writes it → M7 (full inbox, L25). Form item title: kept `inbox.form` `{agent}` (the form's title shows in the chat)**
- after merge: swap needsYou source in compose/live.ts (L) to A2's count **→ done (see L above)**
- edited renderer locales + test/i18n/message-keys.test.ts (accepted) **→ done (recorded)**

## N (wave 2, branch m3-N-native-runtime) — chat e2e works on composed Core

- NOT DONE: composed-Core tests for tool calls through real pipeline (approval asks+runs, steer supersede, outcome_unknown, Retry); register web_fetch/web_search/render_block/request_secret; SessionPorts.forSession; checkpoints (T file tools need checkpoint port in ToolCtx or registry wrap) + rewind-restore composed test; L06 AC 20, 50 (fixture tools in test builds), AC 32 benchmark, AC 73 title test; L07 AC 25 (fake provider streaming Anthropic /v1/messages), L07 AC 6; L28 S1,S3,S14 **→ done by N2 (approval asks+runs, steer supersede, outcome_unknown, Retry, registrations, forSession, checkpoints, AC 20/50/73 local half, L07 AC 25/6); L28 S1, S3 done at closing (`m3-scenarios.contract.ts`); S14 → re-filed M4 (needs a priced cloud connection over the fake server); AC 32 CPU half → M11**
- DECISION needed: headless test Core test.fakeModel.* -> Core-side script player in provider-net behind **KODA_TEST_HOOKS** (recommended) **→ done (R125)**
- contract: sessions.events has no tool.output item (live tool output not streamed) -> add **→ done (0.4.0 additive)**
- X stepEstimates.noteOutput not exposed; A's budget output clamp not applied (AC 44!); shell classes always execute (no G shell-line classifier port -> G has shellClasses? T consumed ToolGuardrails.shellClasses); reasoning not stored; tool result cache in memory **→ done (`accounting.noteStreamed`); budget clamp applied (L09 AC 44 tests); shell classes through G's classifier; reasoning storage → M4; tool result cache in memory: kept (L08 §5.6 allows)**

## CI fix (branch worktree-agent-a012996859da66d1f) — real gaps fixed: denylist for not-yet-existing entries (mac/win), Win32 trailing dots, reparse point open, posix profile

- residuals: built-in denylist resolved once at boot (symlink swap later not followed until restart) -> recompute per decision; Windows step 4 path-based realpath (no GetFinalPathNameByHandleW w/o addon); checked-fs unguarded on Windows (exported) -> guard/throw on win32 **→ done (R127: re-resolved per read; `checked-fs` throws on win32); Windows step 4 path-based realpath → M11 (addon)**

## P2 (merged) — sandboxed shell proven on Linux composed spawner; N2 asked to use spawnerFor(scope) in runs, thread egress into shell result, egress approval

- CI: bwrap+socat step added to ci.yml (ubuntu); macOS Seatbelt suites gated; manual: AC 40 Ubuntu AppArmor, Windows orphan trees (M11) **→ done; manual items (AC 40 AppArmor, Windows orphan trees M11) stay manual**

## R-b (branch worktree-agent-a3cb2d633a8db059e)

- REGRESSIONS vs "no feature removed": undo after answering decision/approval; edit of a sent form; undo toast after Stop; web status-bar counts no longer include simulator agents -> R-c: deferred-commit undo window, Stop undo = retry **→ renderer-owned (R-c)**
- desktop: legacy screens (tasks, code, integrations, reports, inbox list, automations, home, agents home) reject legacy-unavailable -> show loading/error instead of Coming soon -> R-c pass per screen **→ renderer-owned (R-c)**
- mock lacks conversations.fork / sessions.rewind (hidden on web) -> add to mock **→ renderer-owned (R-c)**
- contract: media.allowOnce({url})->{token}, media.addHost({host}) + main koda-img proxy token; header search -> messages.search; messages.versions switcher; status.setFocus on route change **→ done for the contract and Core (R129: `media.*`, main `koda-img`); header search, versions switcher, `status.setFocus` → R-c**
- e2e/electron/chat.electron.ts not written (base lacked runner) -> closing **→ done (closing: chat with approval, reload during a run)**

## V (branch worktree-agent-a2e3da9dc6e786289) — gate behaviour proven, electron 6 passed

- found: S transitions.ts run.interrupted always autoResume:false (auto-resumed run still gets inbox item); S scheduler poke() after stop() re-arms timer; N drive() finally throws on closed DB; NO ONE projects decision blocks onto the agent message for approvals (L09 §5.8.2 step 2) -> closing **→ done (R126 autoResume; scheduler poke after stop; closed-db drive; approval decision blocks R128)**
- not covered: L06 70 (send fixture tool composed) ; S2 "executed once" counter (shell refused guardrail.denied headless -> after N2 spawnerFor); Electron UI assertion of interrupted run; pending agent input delivery after restart (waiting_input); L06 41 notice half (external runtimes M6) **→ L06 AC 70 → open (M4, composed `send` fixture with Stop); S2 executed-once counter done (S2 passes on the real leg); Electron UI assertion of the interrupted run → R-c; waiting_input delivery after restart → M4; L06 AC 41 notice half → M6**

## N2 (branch n2-tool-path) — exit gate approval path passes on real leg

- open: web_search never exposed (native runtime must declare provider native search tool + handle result parts, recordSearch); L06 AC 73 kill-switch/cross-runtime halves; composed Anthropic run (fake model profile prefix_too_large); AC 32 CPU share unmeasured at the first pass **→ re-filed to M4 (closing): needs the provider-native tool in `stream-step.ts` (`anthropic.tools.webSearch_*`), provider-executed result parts mapped to `recordSearch`, catalogue profiles with `webSearch: true` and a fake Anthropic server-tool stream; until then the tool stays hidden (R109). AC 73 kill-switch/cross-runtime halves → M6; AC 32 CPU → M11**
- sandbox library is a process singleton: srt-adapter tracks port per backend instance; second Core in same process keeps dead proxy port -> module-level port or reset on close **→ done (closing: per-library state, reset on close)**
- renderer: render tool.output items (applySessionItem, by stepId/offset, drop on tool.finished, <=4 updates/s); egress approval card target/options **→ renderer-owned (R-c)**
- flaky under load: secrets/row-mac/protocol.test.ts 5s **→ done (closing: root cause was the test helper's iteration budget spent while scrypt ran; `settleOnClock`; plus a real `db.whenIdle` ordering bug found on the way)**
