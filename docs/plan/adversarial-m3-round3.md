# M3 third and final review

Two read-only reviews examined the same code at `0a0d3f35`. Their remit was to check
the previous corrections and report blockers only. The reviewers did not execute tests.
The regression evidence below is from the follow-up implementation, outside the review.
All file paths without a prefix in the tables are relative to `src/core/`.

| Round | Blockers | Major | Minor | Scope                                                                  |
| ----- | -------: | ----: | ----: | ---------------------------------------------------------------------- |
| 1     |       15 |    43 |    44 | Engine 2/8/10, renderer 3/12/17, guardrails 6/12/7, tools 4/11/10      |
| 2     |        4 |    13 |    16 | Guardrails and tools 4/7/7, engine and renderer 0/6/9                  |
| 3     |        1 |     — |     — | One remaining path for round 2 guardrails N3, originally guardrails 10 |

Round 2 also revisited the 58 earlier blockers and majors. It found 38 closed and 20
partial. These are carryovers, not 20 additional findings. Round 3 found changes for all
15 engine and renderer findings and 17 of 18 guardrails and tool findings. The links to
the first two reviews and the implementation reports are in [the handoff](handoff.md).

## Guardrails and tools

| Round 2         | Earlier item      | Review evidence                                                                                                                                                                                                                                    |
| --------------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| N1              | Guardrails 4      | Raw facts at `tools/pipeline/decision-facts.ts:110`, composed `api/compose/guardrails-pipeline.test.ts:615`.                                                                                                                                       |
| N2, N5, N6, N10 | Guardrails 14, 17 | Positive grammar at `guardrails/argv/posix-lexer.ts:32` and `grammar.ts:109`, differential and argv cases including ambiguous syntax.                                                                                                              |
| N3              | Guardrails 10     | **Blocker at review.** `workspace/local/list.ts:19` read ignore rules before review. Fallback search used the same function in `workspace/local/search.ts:139`. `api/compose/runner-tools.ts:114` supplies review and uses this fallback.          |
| N4              | Guardrails 6      | Nested Git inventory and exit reconciliation in `sandbox/sandbox.ts:106`, `git-reconcile.ts:80`, `nested-git.test.ts:52` and `sandbox.posix.test.ts:359`. External readers may observe newly created metadata before exit.                         |
| N7              | Tools 10          | `tools/pipeline/pipeline.ts:134`, `replay.ts:96` and composed `api/compose/recovery.test.ts:845` cover replay and the single executor.                                                                                                             |
| N8, N9, N13     | Tools 2, 13       | `secrets/row-mac/entries/others.ts:105`, `reader.ts:129`, `guardrails/budgets/store.ts:165`, composed `covered.test.ts:297` and `runner-tools.test.ts:1586`.                                                                                       |
| N11, N12        | —                 | `api/compose/guardrails-pipeline.test.ts:377` covers delete access. `sandbox/scan.ts:9` controls traversal.                                                                                                                                        |
| N14, N15        | Tools 6           | `provider-net/guarded/address.ts:150`, `media-allowlist.ts:30`, `loopback.test.ts:163`, `guarded-fetch.test.ts:282` cover address and error handling.                                                                                              |
| N16             | Guardrails 16     | `api/compose/runner.ts:354` and `runner-adversarial.test.ts:285` check failure of the limits adapter.                                                                                                                                              |
| N17             | Guardrails 18     | `vitest.config.ts:46` requires the sandbox for the Node project in Linux and macOS CI. `test/lint/ci-workflow.test.ts:67` checks the CI obligation.                                                                                                |
| N18             | —                 | `settings/store.ts:72` and `api/compose/covered.test.ts:94` check trusted settings.                                                                                                                                                                |
| Prior partials  | Guardrails 13, 15 | `api/compose/guardrails-pipeline.test.ts:436,569` covers moves and shell writes. `api/compose/guardrails.ts:132` narrows run facts. The new producers for provider search (M4) and delegation caps (M7) still require their own integration tests. |

Foreign restore discards unfinished local scan authority in `storage/seal-work.ts:91`.
The recovery hook is installed at `api/compose/recovery.ts:100`.

### Blocker follow-up

A pending instruction file had a hard link named `.gitignore`. Its contents hid an ordinary
file even though a direct read of those instructions was denied. Before `f45151b7`, four
regressions failed in three suites. The composed case received empty results from both
`list_dir` and `search_files` while the approval was pending.

The workspace now uses the regular verified reader for these rules. It checks the open
file's identity, scope, type, size and reviewed content. A reviewed ripgrep helper delegates
rule filtering to the Core. The composed test proves a pending alias has no effect and an
approved one takes effect. The sandbox suite checks denial, restart, later edits, hard links
and symlinks. All four regressions passed. The final eleven suites passed 162 tests on Linux
with mandatory sandboxing and 161 with one platform skip on macOS. This resolves the blocker.
No new policy decision or fourth review is needed.

## Engine and renderer

Renderer paths start at `src/renderer/src/`. Locations refer to the reviewed revision.

| Round 2       | Earlier item | Review evidence                                                                                                                                                                                                       |
| ------------- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| N1            | Engine 7     | `tools/pipeline/pipeline.ts:127`, `api/compose/runner.ts:353` and `runner-adversarial.test.ts:817` check ordering and a second approval.                                                                              |
| N2, N3        | —            | `engine/recovery/rehydrate.ts:207`, `engine/runner/driver.ts:308`, `waits.ts:143`, composed `api/compose/recovery.test.ts:393,416`.                                                                                   |
| N4, N5        | Engine 5     | `api/compose/runner-holds.ts:95`, `engine/scheduler/scheduler.ts:69`, `status/service.ts:209`, composed `runner-adversarial.test.ts:921`, `recovery.test.ts:505` and `live.test.ts:240`.                              |
| N6            | —            | `features/chat/components/ConversationTaint.tsx:13`, `blocks/media/RemoteImage.tsx:38` and `RemoteImage.test.tsx:138` check image permission and session taint.                                                       |
| N7            | Engine 4     | `api/compose/runner-inputs.ts:31,86`, `runner.test.ts:199` and `runner-adversarial.test.ts:561,591`.                                                                                                                  |
| N8, N9        | —            | `engine/runner/waits.ts:57,123`, `driver.ts:280`, composed `runner-adversarial.test.ts:393` and `runner-tools.test.ts:432,472`.                                                                                       |
| N10           | Renderer 3   | `tools/ui/input-tools.ts:55`, renderer `shared/lib/deferred-answers.ts:117,226`, `deferred-answers.test.ts:174` and the main process flush barrier. Forced exit before handoff and browser unload remain best effort. |
| N11           | —            | `test/contract/m3-renderer-numbers.contract.ts:50,156` covers empty context, session taint and live output.                                                                                                           |
| N12           | —            | `engine/runner/driver.ts:239`, `failure.ts:81`, `engine/runs/rows.ts:176`, renderer `app/data/command-feedback.test.ts:17`.                                                                                           |
| N13           | Renderer 2   | `provider-net/stream-step.ts:260`, `one-shot.ts:119` and composed `runner-adversarial.test.ts:691`.                                                                                                                   |
| N14           | Renderer 5   | `tools/pipeline/finish.ts:106`, `api/compose/runner-context.ts:119,238` and `history-steps.test.ts:117,352,485` preserve per-step history.                                                                            |
| N15           | Renderer 1   | `agents/view.ts:123` and renderer `features/agents/lib/creation.ts:241`, `counts.desktop.test.tsx:58,107` cover unknown counts.                                                                                       |
| Prior partial | Renderer 15  | At review, `test/contract/m3-usage.contract.ts` covered local completed, rejected and interrupted calls. Priced and unknown cloud totals still needed proof across both transports.                                   |

### Follow-up for renderer item 15

The cloud usage cases at `824fdc97` exercised both transports against the same scenarios.
They distinguish unavailable cost, calculated cost, a provider-reported amount, interrupted
partial usage and cancellation before the first reply. The shared calculation is recorded
in [ADR 0023](../adr/0023-shared-usage-pricing.md). The S14 headless case at `4d0f52d9`
also verified that a priced call can hold and later resume an existing run. This resolves
the earlier pricing gap without consuming another review round.

### Additional integration checks

- The original production build retained test RPC names, then a transport
  test caught an incomplete registration of the test contract. The Vite probes now build
  both variants, and the real contract checks call the test methods over a socket.
- Seven approval scenarios failed because the Linux fixture used one directory for the
  workspace and protected application data. The launch fixture now supplies distinct
  XDG roots, reuses a profile across launches and checks that the directories differ.
  The path protection is unchanged.
- On a disposable Linux guest, the mandatory sandbox run passed the 30 tests in the
  host runtime, child environment, shell timeout and POSIX sandbox suites. We placed
  logging shims before the actual tools on the executable search path, launched the
  compiled test CLI with synthetic settings and recorded only whether those settings
  were present. Neither of two bubblewrap launches nor the socket bridge launch inherited
  the test flags, extra locale marker, parent marker or proxy credentials. The shims
  passed their arguments to the installed binaries. This checks the library-owned
  subprocesses in addition to those created by the Koda spawner.
- The two shutdown controls first failed to notice a planted synthetic marker. They
  now detect it on both normal close and crash. The child fixture's positive controls
  detect an explicit marker in either the argument list or the allowed environment.

- The installed SDK attempted to download a generated file in the one-shot path.
  Four adapter tests and a composed title test failed before `5104dacf`. The fix protects
  both calls and preserves inline content and unknown usage. The focused suites passed
  351 tests. [The verification log](../testing/verify-log.md#m3) separates fixture evidence
  from the checks that need a live provider or signed package.

- A Windows integration run ended a polling assertion during the second anchor read.
  A 1,250 ms response reproduced the failure locally. Waiting for the write handler
  allowed the test to prove the data directory remained locked at 1,999 ms and was
  released on timeout. The product deadline did not change. See R240.

- Linux CI on `d4f66229` passed 149 browser tests but timed out in the image and
  deep-link desktop cases. Each closes a desktop as soon as a run ends. Three
  single-CPU runs reproduced the image timeout. A separate diagnostic run confirmed
  a native quit prompt with one reported active run after the completed response.
  The 250 ms activity broadcast was stale. Five tests failed before the private
  activity read was added. After the change 49 focused tests passed. Four rounds
  on one CPU passed all 16 desktop cases without retries, including Cancel, Keep
  running, a held run and the two original failures. See R241 and
  [ADR 0026](../adr/0026-quit-activity.md). The earlier `f75e240c` navigation timeout
  was not reproduced in eight paired runs. It is distinct from the observed prompt.

- In the Linux desktop run at `55cc3a77`, 29 cases passed and one timed out during
  cleanup. The approval was recorded and the run completed. Holding the provider reply
  reproduced a last-window decision to stay alive followed by a quit confirmation
  in three of three diagnostic runs. The test had requested a separate quit while
  the work it approved was still running. R242 keeps the five-second delivery
  assertion and verifies the completed run and the file it wrote before cleanup.
  The corrected case passed three consecutive times on one CPU with retries disabled.

The review did not exercise an actual vendor account, an OS keychain or a signed installer.
The automated checks use simulated providers, temporary data and simulated operating-system
bridges where noted. The machine-dependent release work remains in the manual checklist.
