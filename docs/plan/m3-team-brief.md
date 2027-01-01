# M3 implementation team: shared brief

Every implementer of an M3 package reads this first, then `AGENTS.md`,
`docs/spec/logic/L00-overview.md`, `docs/spec/logic/RECONCILIATION.md` (R98, and R103 to R116 for
M3), the L-docs of its package and its own package section in `docs/plan/m3-work-breakdown.md` §3.
The package section lists the goal, the owned directories, what it builds, the ports it offers and
consumes, and the acceptance criteria (ACs) in scope. §4.1 of the breakdown (security) binds every
package; §6.2 records the decisions already taken (adopted as R103–R116), so do not reopen them.

## How to start

```bash
git reset --hard <team-commit>   # the SHA in your task prompt (the commit that adds this file)
pnpm install --offline           # fall back to `pnpm install` if the store misses a package
pnpm check                       # green before you change anything
```

## State you start from

- Contract **0.4.0** is **frozen**. 210 procedures (135 at M2; 75 new, all `since: '0.4'`):
  - L06 (S): `messages.*` 6, `sessions.*` 6, `runs.*` 9, `queue.continue`, `conversations.fork`,
    `switchModel`, `export` — `rpc/sessions.ts`, `runs.ts`, `sessions-meta.ts`;
  - L07 (X): `chat.slashCommands` — `rpc/context.ts`;
  - L08 (T, U): `tools.*` 4, `toolCalls.*` 2, `shellJobs.*` 3, `toolInputs.answer` — `rpc/tools.ts`;
  - L09 (G, A, P, M): `guardrails.*` 21, `approvals.*` 5 — `rpc/guardrails.ts`, `approvals.ts`,
    `guardrails-meta.ts`;
  - L10/L21/L22/L25 (L, A): `agents.live`, `usage.today`, `status.*` 4, `needsYou.list`, `count` —
    `rpc/live.ts`;
  - V: the frozen `system.v1.listRuns`, `stopRuns` (`rpc/system.ts`); N, V: `test.fakeModel.load`,
    `calls`, `test.crash` (`rpc/test-hooks.ts`, test builds only).
- Entities in `src/contracts/entities/`: `session.ts`, `message.ts`, `message-blocks.ts`,
  `session-events.ts`, `runtime.ts` (R103), `tool.ts`, `guardrails.ts`, `context.ts`, `status.ts`;
  views `chat`, `agent` extended. Errors in `errors-m3.ts` (80 codes), events in `events-m3.ts`,
  covered rows in `security/covered-rows.ts`. Message keys (`agent.activity.*`, `tool.*`,
  `inbox.decision.*`, `guardrails.reason.*`, `run.notice.*`, …) exist in en and pt-BR.
- Seven migrations in `src/core/db/migrations/` (SCHEMA_HEAD `20261221000600_needs_you`), tested by
  `m3-schema.test.ts` and `m3-constraints.test.ts`:
  - `20261221000000_engine_sessions`: `sessions`, `runs`, `steps`, `session_events`,
    `projections`, `messages`, `message_reactions`, `checkpoints`, `file_preimages`; ALTERs
    `conversations` (`active_session_id`, `external_thread_key`) and `secure_forms.run_id`;
  - `20261221000100_engine_processes`: `processes`;
  - `20261221000200_context_init`: `context_snapshots`, `message_token_estimates`,
    `section_token_cache`, `token_calibration`;
  - `20261221000300_tools_init`: `tool_definitions` (+ `tool_definitions_fts`), `tool_calls`,
    `shell_jobs`, `session_tools`, `agent_inputs`;
  - `20261221000400_guardrails_init`: `guardrail_rules`, `approvals`, `budgets` (two seeded),
    `budget_state`, `run_budget_extensions`, `guardrail_decisions`, `session_taint`, `run_urls`,
    `tainted_files`, `guardrail_first_use`, `guardrail_recipients`, `egress_hosts` (15 defaults),
    `guardrail_state` (row 1), `unsandboxed_targets`;
  - `20261221000500_row_mac`: `guardrail_narrowings`, `settings.mac`;
  - `20261221000600_needs_you`: `needs_you`.
- Routes: `src/core/api/routes/{sessions,context,tools,guardrails,live,recovery}.ts` hold one
  `notImplemented(path)` handler per new procedure (answers `rpc.not_found`, absent from
  `system.capabilities`; `m3-stubs.test.ts`). The mock Core answers `rpc.not_found` for all of them
  until R-a lands.
- Module skeletons (only `ports.ts` and `index.ts`): `core/{runtimes,tools,workspace,guardrails,
context,sandbox,processes,egress-proxy,status}` and `core/engine/runner`. The lint boundary rule
  covers them (`test/lint/eslint-rules.test.ts`). `compose.ts` carries the M3 construction order
  (breakdown §2.5) as a comment block after the M2 block.
- Host bridge (`src/contracts/host-bridge.ts`): `vault.anchorRead/Write/Delete`, `os.appMetrics`,
  `os.globalShortcut.register/unregister`, `tray.setState`, and main → Core `shortcut.fired`,
  `tray.action`. Main answers the anchor calls `{ unsupported: true }` and the rest
  `core.internal` (`src/main/bridge-handlers.ts`) until M, L and R-b land them.
- Dependencies, exact pins: `gpt-tokenizer` 4.1.2, `@vscode/ripgrep` 1.18.0 (binary unpacked from
  the asar), `@anthropic-ai/sandbox-runtime` 0.0.83, `turndown` 7.2.5 (+ `@types/turndown`).
- Lint: `child_process` only in `core/processes` (plus the M1 `settings/host-sources.ts` until P
  moves it); renderer imports of `app/activity` are banned outside `App.tsx` (R-a removes the
  exemption). `pnpm check` is green. Keep it green.

## Frozen files

Do **not** edit, even to unblock yourself: `src/contracts/**`, `src/core/db/migrations/**`,
`package.json`, the lockfile, `eslint.config.js`, every `tsconfig*.json`, `vitest.config.ts`,
`vite*.ts`, `electron.vite.config.ts`, `src/core/api/router.ts`, `src/core/api/compose/**`,
`src/core/kernel/faults.ts`, `test/fake-model/**`, `test/fixtures/**`, `test/contract/transport.ts`,
`AGENTS.md` and `docs/spec/logic/RECONCILIATION.md`. Need a change there? Finish what you can and
list the exact change and the reason in your report. Do not work around a missing contract field by
widening types or casting.

Two delimited exceptions, reviewed by the coordinator at merge: your package's entry in
`ModuleFacades` plus the `deps.<facade>` argument of your routes call in `router.ts` (one line
each), and one block at your step of the M3 comment in `compose.ts` calling a `create<Module>(deps)`
factory from a new `compose/<area>.ts` you own.

## Security rules (breakdown §4.1, verbatim)

1. **Path scope and tool sandboxing.**
   - Every path argument of every tool goes through G's §5.9 algorithm before any `fs` call:
     NFC, realpath of the deepest ancestor, component-wise compare, `O_NOFOLLOW` plus handle
     re-resolution, temp-and-rename writes, `lstat`-only listing.
   - The denylist applies in every mode, including `full-access`, and inside the sandbox profile.
   - File tools never write inside `.git`.
   - Every `execute` runs inside P's sandbox on macOS and Linux, or is denied
     (`sandbox_unavailable`) until the user turns on `allowUnsandboxed` for that target with the
     acknowledgement.
   - No package calls `child_process` directly: only `ProcessSpawner`. A lint rule bans it outside
     `core/processes`.
2. **Taint.**
   - A session that read untrusted content (`web_fetch`, a networked shell, an unsandboxed shell,
     marked files, tool-output pages of an untrusted result) is `tainted`.
   - While tainted, every `execute send spend delete publish` call, and every `write` with
     `network`, **asks**. No allow rule and no mode skips this (steps 14 and 22).
   - `request_secret` is not exposed.
   - Only `fetch-only` egress is allowed, and only URLs present verbatim in a search result or a
     user message are fetched without asking (step 23).
   - Compaction never clears taint; only `/clear` and `guardrails.clearFileTaint` do.
   - Tool results are wrapped in the untrusted envelope with a fresh 16-hex id that a result
     cannot close (L08 AC 5).
3. **Approvals fail closed.**
   - An expired approval denies the call and holds the run `approval-expired`. Nothing is executed
     on expiry, on Core restart, or on kill-switch engagement.
   - A missing, malformed or late answer is a deny.
   - Exactly one answer wins (AC 15).
   - `always-allow` is never offered for `spend`, for unattended runs, or for tainted
     `write-capable` egress.
   - A rule created while the vault is locked is not saved, and the card says so.
4. **No secret in transcripts, events, logs or tool results.**
   - Tool output, shell job output and model text pass the streaming redactor
     (`secrets/redactor.ts` stream mode) before they reach `session_events`, blobs, logs or the
     wire.
   - Events and `guardrail_decisions` store only `args_digest` plus a redacted target.
   - `request_secret` returns refs (`secret://`), never values.
   - The L28 I2 canary scan runs over `session_events`, `messages`, `tool_calls`, blobs, logs and
     the fake model's recorded request bodies after every M3 integration scenario. It runs through
     the interceptor (owed from M1 P2).
5. **Child environment allow-list.**
   - Every spawned process gets only L03 §5.5's allow-list, plus the four shell variables of L08
     §5.10 and the per-worktree cache variables of L09 §5.10.
   - `SSH_AUTH_SOCK`, cloud keys and tokens never pass (L03 AC 10).
   - The static test of L03 AC 53 covers `core/processes`.
6. **SSRF guard for web fetch.**
   - `web_fetch` and `render_block` images use only `net.guardedFetch`.
   - All A/AAAA records are checked; the connection is pinned to the checked IP; each redirect hop
     is re-checked.
   - No cookies, auth or referrer are sent.
   - Loopback is allowed only for a port the same session's shell job holds, on the local target,
     and never a Koda port.
   - The AI SDK's own URL download is disabled (Q16), so no model-directed fetch bypasses the guard.
7. **Recovery never repeats side-effecting calls.**
   - `tool.started` is committed before the first side effect.
   - At boot, an open call in the remote-effect, process or home-effect set becomes `unknown` with
     an `outcome_unknown` approval. It is never re-run automatically, and `runs.resume` is refused
     until it is resolved.
   - `run_again` is an explicit human answer.
   - Auto-resume (`safe`) re-queues only runs whose open calls were `read`/`write` and failed with
     `run.interrupted`.
8. **Integrity.**
   - Rows that widen access (`COVERED_ROWS`) are written only through `prepareCovered` and
     `rowMac`.
   - A row found unsigned, invalid or replayed is reset to its narrower default, and modes are
     capped at `ask` until reviewed.
   - No tool can change permissions, mode, grants, rules, egress or budgets (L08 AC 19, static
     test).
9. **Kill switch.**
   - Engaging it works while the vault is locked, from the status bar, tray, global shortcut and
     RPC, and takes effect within 1 s.
   - While engaged, no transition leads to `queued` or `running`, and no model call (title,
     compaction) is made.
10. **Determinism and validation.**
    - Model output, tool input, tool results crossing back into the Core, fake-model scripts and
      `test.*` inputs are Zod-parsed.
    - Time comes from `kernel/clock`, including the expiry and mood timers.
    - `test.*` procedures exist only when `__KODA_TEST_HOOKS__` is true. A bundle test asserts
      their absence in the production build.

G, M, P, T and U merge only after an adversarial review (breakdown §4.2, at most 3 rounds).

## Fakes to use

No test reaches a vendor. The `node`, `contract` and `contract-real` Vitest projects run behind the
**egress guard** (`test/setup/egress-guard.ts`); only `pnpm test:smoke` runs without it.

- **Fake model** (`test/fake-model`): the L28 §5.2 script, now with `when.systemIncludes`, per-item
  `delayMs` (waits on the fake clock) and `usageOnAbort`; `aborts` records each cut call.
  `loadFakeScript(json)` parses the JSON form for `test.fakeModel.load` and rejects `system`
  (RegExp) (Q13).
- **Run fixtures** (`test/fixtures/runs`): `textReply`, `writeNeedsApproval`, `shellCall`,
  `sendClassCall`, `budgetCrossing`, `longReply` (`RUN_FIXTURES`), shared by Core tests, contract
  suites and the mock Core.
- **Fixture tools** (`test/fixtures/tools`): `FIXTURE_TOOLS` — `fixture_<class>` for each class,
  `fixture_inert`, `fixture_slow`, `fixture_fail` and `fixture_crash` (`process.exit`, L06 AC 40);
  registered only in test builds.
- **Faults** (`src/core/kernel/faults.ts`): `FaultPoints` with the seven named points
  (`tool.afterStarted`, `tool.beforeFinished`, `log.afterAppend`, `rowMac.afterStep1`,
  `rowMac.afterStep2`, `seal.beforeAnchor`, `approval.beforeResolve`); `noFaults` in production,
  `recordingFaults(armed)` in unit tests, `faultsFromEnv(process.env.KODA_FAULTS, exit)` in test
  builds for real-process crash tests.
- **Kernel** (`src/core/kernel/testing.ts`): `fakeSandbox(status)` records profiles and never
  confines; `fakeAnchor({ supported, delayMs, clock })` stands in for the macOS anchor bridge; plus
  `testKernel`, `FakeClock`.
- **Core**: `migratedTestDb` (`src/core/db/testing.ts`), `openTestCore` and friends
  (`src/core/api/testing.ts`), `testKeyWrapper` for the vault; `test/fake-provider-http` for HTTP.
- **Contract harness**: `test/contract/transport.ts` spawns the real Core with `KODA_TEST_HOOKS=1`
  and `KODA_TEST_PROVIDER_BASE`.

Only `*.test.ts` files may import `test/**` fakes and the `testing.ts` helpers (lint rule). A port
another package implements is faked in your own `core/<module>/testing.ts`.

## Rules of the team

1. You work in your own git worktree, started as in "How to start". Commit there in small commits,
   one concern each; do not push, do not merge, do not touch other branches.
2. **Commit trailer.** End every commit message with exactly the two trailer lines your task prompt
   gives you (`Co-Authored-By: …` and `Claude-Session: …`), and name no model anywhere else.
3. Edit only the directories your package owns (tables below), plus the two exceptions of "Frozen
   files". The coordinator resolves conflicts in `router.ts` and `compose.ts`.
4. Other modules are reached through ports you declare in your `ports.ts`, with a fake in your
   tests. Never import another module's implementation. Domain events go through
   `kernel.domainBus`.
5. Spec first. Where the L-doc is silent or wrong for M3, make the narrowest choice, edit the L-doc
   section in the same commit, and list it in your report. `m3-verify` markers (breakdown §5.4) are
   checked against the vendor's documentation or the installed package, with the evidence in
   `docs/testing/verify-log.md`. Nothing a later milestone owns (breakdown §5.3) is built early.
6. Core code: time from `kernel/clock`, ids from `kernel/ids`, no `Date.now()`, `Math.random()` or
   `setTimeout` in logic; Zod at every boundary; `KodaError` with a catalogued code; message keys,
   never prose; secrets never in logs, events, errors or RPC results; files under about 250 lines;
   named exports; no `any`.
7. Every AC in scope gets a test whose name starts with the AC id, e.g. `it('L06 AC 13: …')`. An AC
   you cannot cover is listed in the report with the reason.
8. New user-facing strings: Core packages do not edit renderer locale files. List each key with its
   English and pt-BR text in the report (R-a and R-b add them).
9. **Contract suites.** Each package that serves procedures writes `test/contract/m3-<area>.contract.ts`
   with shape cases on both legs; guard the mock leg with `MOCK_IMPLEMENTED`
   (`services/mock-core/implemented.ts`) until R-a's handlers land. R-a owns `behaviour.list.json`
   (regenerate with `pnpm contract:top-commands -- --write` once the renderer calls
   `sessions.send`).
10. Before reporting: `pnpm check`, `pnpm format:check` and `pnpm test:contract` pass in your
    worktree; N and V also run `pnpm test:contract:real`; R-b also `pnpm e2e` and
    `xvfb-run -a pnpm e2e:electron`.

## Model per package (owner's rule, 2026-12-12)

Implementers are not all the same model. The coordinator picks per task, for productivity and cost:

- **Sonnet**: well-bounded work on a known pattern — wiring renderer stores, mock Core handlers,
  strings and translations, contract suites, projections and producers, small test fixes.
- **Opus**: hard design or security risk — the native runtime and run driver, crash recovery,
  guardrails, the vault and row MAC, the sandbox, and integrations that cross several modules.
- Effort follows the size of the task. Adversarial audits stay on the model the owner set for them.
- The machine is memory-constrained: at most about four implementers at once, and each runs one
  heavy command at a time.

## Wave 1 (9 implementers, start together)

| Pkg | Goal (breakdown §3)                                         | Owns                                                                                                                                                                                                                                                        | Contract suite                 |
| --- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| S   | L06 sessions, runs, log, projection, queue, streaming       | `core/engine/{sessions,runs,messages,log,queue,scheduler,streams,checkpoints}/`, edits in `core/engine/conversations/`, `api/routes/sessions.ts`                                                                                                            | `m3-sessions.contract.ts`      |
| X   | L07 M3 half: assembly, prompts, token accounting            | `core/context/**` (incl. `prompts/`, R105), `api/routes/context.ts`                                                                                                                                                                                         | `m3-context.contract.ts`       |
| T   | L08 registry, pipeline, workspace, file and shell tools     | `core/tools/{registry,pipeline,truncate,envelope,result-store,files,shell,jobs,meta}/`, `core/workspace/**`, `api/routes/tools.ts` (`tools`, `toolCalls`, `shellJobs`)                                                                                      | `m3-tools.contract.ts`         |
| U   | web, ui, meta tools, `request_secret`, `GuardedFetch`       | `core/tools/{web,ui,secret}/`, `core/provider-net/guarded/` (+ one export line in `provider-net/index.ts`), `toolInputs.answer` in `api/routes/tools.ts`                                                                                                    | `m3-tools-ui.contract.ts`      |
| G   | L09 policy engine: decide, rules, argv, paths, taint, lists | `core/guardrails/{decide,modes,rules,argv,paths,taint,egress-lists,audit,explain,enforcement}/`, `core/guardrails/index.ts`, `ports.ts`, rule/egress/taint/query handlers in `api/routes/guardrails.ts`                                                     | `m3-guardrails.contract.ts`    |
| A   | approvals, budgets, kill switch, loop limits                | `core/guardrails/{approvals,budgets,kill-switch,limits}/`, `approvals.*`, budget, limit and kill-switch handlers in `api/routes/guardrails.ts`                                                                                                              | `m3-approvals.contract.ts`     |
| M   | row MAC, covered rows, anchor, legacy seal (R104)           | `core/secrets/row-mac/**`, `core/secrets/covered-rows.ts`, `core/secrets/vault.ts`, `src/main/bridge/vault-anchor.ts`, `guardrails.reviewIntegrity` handler                                                                                                 | `m3-integrity.contract.ts`     |
| P   | process spawner, sandbox, egress proxy                      | `core/processes/**`, `core/sandbox/**`, `core/egress-proxy/**`, `guardrails.setAllowUnsandboxed` handler                                                                                                                                                    | `m3-sandbox.contract.ts`       |
| R-a | renderer data layer, mock Core, simulator move              | `services/mock-core/handlers/{sessions,runs,messages,tools,approvals,guardrails,status,live,usage}.ts`, `services/mock-core/simulator/**`, `services/views/{chat,tools,approvals,status}.ts`, `services/data/streams.ts`, the `app/activity` lint exemption | `m3-renderer-meta.contract.ts` |

## Wave 2 (7 implementers, after S, X, T, G, A wave 1 and M merge)

| Pkg   | Goal (breakdown §3)                                                | Owns                                                                                                                                                                                                               | Contract suite / e2e                                 |
| ----- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------- |
| N     | native runtime and run driver (Q16 download refusal)               | `core/runtimes/{ports.ts,index.ts,native/**}`, `core/engine/runner/**`, the `test.fakeModel.*` routes in `api/routes/recovery.ts`                                                                                  | `m3-runs.contract.ts`                                |
| V     | recovery, outcome-unknown, quit gate, `system.v1` runs             | `core/engine/recovery/**`, `KODA_FAULTS` adoption tests, `system.v1.listRuns`/`stopRuns` and `test.crash` in `api/routes/recovery.ts`                                                                              | `e2e/electron/run-recovery.electron.ts`              |
| L     | live facts, mood and activity, status stream, today                | `core/status/**`, `core/agents/live/**`, `core/usage/{today,spend}.ts`, `agents.live`, `status.*`, `usage.today` in `api/routes/live.ts`                                                                           | `m3-status.contract.ts`                              |
| R-b   | chat, composer, pending card, run controls, status bar             | `features/chat/**` (store, transcript, blocks, composer, pending), `shared/agents/live-store.ts`, `features/statusbar/**`, the `approvals.answer` part of `features/inbox/store.ts`, deletion of `app/activity/**` | `e2e/flows.spec.ts`, `e2e/electron/chat.electron.ts` |
| A     | producers: needs-you (`run:`, `apr:`; R106), inbox producers       | `core/inbox/{producers,needs-you}/`, `needsYou.*` in `api/routes/live.ts`                                                                                                                                          | in `m3-approvals.contract.ts`                        |
| P2    | sandboxed shell end to end on Linux and macOS CI                   | as P; L09 AC 26 and 45                                                                                                                                                                                             | `m3-sandbox.contract.ts`                             |
| S2/X2 | rewind restore and fork taint (S2); BP placement per provider (X2) | as S and X                                                                                                                                                                                                         | as S and X                                           |

Merge order and gates: breakdown §5.1. Exit gate: §5.2.

## Report

The report is your **final message** to the coordinator. Do not write it to a file. It lists:

- branch name and the list of commits;
- ACs covered, by id, and ACs not covered with the reason;
- facade and ports you offer, ports you consume through fakes;
- changes you need in frozen files, each with the reason;
- spec edits you made, and `m3-verify` markers you settled with their evidence;
- strings to add (key, en, pt-BR);
- the last lines of `pnpm check` and `pnpm test:contract`.
