# M5 exit evidence

These results apply to [`87103ff7`](https://github.com/ryan-mf-eloy/koda/actions/runs/50098037619). The same production files,
test sources, scripts and dependencies were measured at `c7819362`.
The intermediate commit only updated documentation.

## Local commands

Run one command at a time. Use macOS arm64 with Node 24.21.0,
pnpm 10.28.0, `CI=1` and at most eight workers. For the Xvfb command,
use the same Git archive on a separate Debian 12 arm64 VM, Node
24.24.0, the same version of pnpm, a fresh installation from the
frozen dependency lock and a four-worker limit. Playwright ran Electron
with one worker. These fourteen commands exited with status zero.
Durations include their build steps. The first Linux attempt failed in a
different environment, documented [below](#linux-desktop-prerequisites).

| Command or check                                            | Result                                           | Seconds |
| ----------------------------------------------------------- | ------------------------------------------------ | ------: |
| First `pnpm check`                                          | 6,999 passed, 31 skipped                         |   243.5 |
| Second `pnpm check`                                         | 6,999 passed, 31 skipped                         |   245.2 |
| Third `pnpm check`                                          | 6,999 passed, 31 skipped                         |   248.4 |
| `pnpm format:check`                                         | Passed                                           |    23.6 |
| `pnpm build`                                                | Passed                                           |     1.9 |
| `node --experimental-strip-types scripts/release-bundle.ts` | Production bundles accepted                      |     0.1 |
| `pnpm test:contract`                                        | 191 passed, 180 skipped                          |     5.0 |
| `pnpm test:contract:real`                                   | 370 passed, 1 skipped                            |    29.1 |
| Check test markers in main, preload and renderer            | All three test bundles rejected                  |     0.1 |
| Repeat both transports with the matrix reporter             | 370 passed, 1 skipped                            |    33.5 |
| `pnpm e2e -- --trace off`                                   | 156 passed                                       |    86.6 |
| `pnpm e2e:electron --trace off --retries 0`                 | 56 passed                                        |   213.1 |
| `xvfb-run -a pnpm e2e:electron`                             | 56 passed                                        |   197.9 |
| `pnpm spec:coverage --report`                               | 704 named, two checklist entries and 654 missing |     1.8 |

Both Electron runs passed the same 56 cases by source location and
title. Six came from the MCP application, draft and management files.
The browser count includes the same [30 routes](../../../e2e/a11y.spec.ts)
in three accessibility passes, English dark and light plus Brazilian
Portuguese dark. The assertion covers serious and critical violations.

The [bundle detector](../../../scripts/release-bundle.ts) accepted the
production output. After the test build the same detector reported the
expected test markers in all three outputs. The matrix repeat used
`pnpm test:contract:real --reporter=default --reporter=./test/contract/matrix-reporter.ts`.
See the [contract breakdown](../m5-contract-evidence.md) for typed
refusals and successful responses. The single local combined-suite skip
was the [PWA build](../../../test/contract/renderer-meta.contract.ts), due
in M10. Repeated cases overlap. The coverage report is informational.
The normal check enforces the regression floor. Strict coverage still
exited with status one. Its 654 missing identifiers matched the
[assignment table](../m5-acceptance-evidence.md#primary-assignments-after-m5)
exactly. It also reported 28 unrecorded marker lines.

The mock-only command ran after both the desktop and web outputs existed.
An independent offline comparison used a clean Linux archive of the
same commit. Without either output, it passed 189 tests and skipped 182.
After `pnpm build` and `pnpm exec vite build --config vite.web.config.ts`,
it passed 191 and skipped 180. Only the two optional bundle checks in
[renderer metadata](../../../test/contract/renderer-meta.contract.ts)
changed across the 41 files. The hosted job runs the mock before either
build.

## Linux desktop prerequisites

A first Xvfb attempt in an existing Linux container took 288.4 seconds.
It passed 47 cases, failed six twice each and did not run the remaining
three cases in the serial settings group. The following controls used
the same revision.

- Both [widget tests](../../../e2e/electron/mcp-app.electron.ts) waited
  for an approval. The [namespace check](../../../src/core/sandbox/status.ts)
  failed. In an instrumented repeat of the default widget test, the
  disposable database recorded one denial for the inspection tool,
  classified as execution. The reason was `sandbox_unavailable`. There
  were no corresponding approvals. The query inspected only the decision,
  class, reason and count. Waiting longer would leave that refusal intact.
- Three [media cases](../../../e2e/electron/media.electron.ts) failed on
  image commit. The [profile photo](../../../e2e/electron/settings-context.electron.ts)
  never received a preview. The incremental dependency tree marked the
  direct [Wasm codec](../../adr/0053-linux-image-workers.md) as skipped.
  The same entry the worker resolves produced `MODULE_NOT_FOUND`.
  Restoring only `@img/sharp-wasm32` and its missing `@emnapi/runtime`
  dependency from a fresh installation let all eight media and settings
  cases pass in that container. Its namespace check still failed.

For a full Linux repeat, use a fresh frozen install and verify
`node -p "require.resolve('@img/sharp-wasm32/sharp.node')"` in the project.
The Debian VM resolved the binding. With `KODA_REQUIRE_SANDBOX=1`, both
Linux confinement tests and all five S8 cases passed there. Only the
Windows batch case was skipped. All six cases that failed in the container
passed in the full VM suite without a retry. The production code, policy,
test timeouts and assertions were unchanged. Recheck the installed
codec in the packaged app in M11.

A second combined contract run in this VM with the sandbox required
passed 370 cases and skipped the PWA check. All 361 paths had the same
success or typed refusal classification on both systems. Three reads,
`approvals.list`, `runs.get` and `shellJobs.list`, differed in the number
of calls. Each difference matched the difference in validated calls.
All other data in those three matrix rows matched.

The [real router](../../../src/core/api/compose/api.ts) excludes
[placeholder handlers](../../../src/core/api/routes/shared.ts) from
the advertised set. The [mock](../../../src/renderer/src/services/mock-core/implemented.ts)
builds it from its implementation map. The [capability test](../../../test/contract/m3-coverage.contract.ts)
compared each complete list with the versioned contract. On both operating
systems the real Core returned data or frames on 302 of 358 production
paths. The mock did so on 335. The other 56 and 23 paths respectively
each had at least one [domain response](../../../test/contract/matrix.ts).
A missing method, a transport failure or a stream without a frame would
not have established that result.

### Production handshake

A supplementary offline Linux run built the production CLI, verified
its bundle markers and queried `system.hello` using a disposable profile.
The web mock ran with test hooks off as well. The original test helper
tried to look up `test.fakeModel` before the handshake because it iterates
the static TypeScript inventory. In a disposable copy of the test helper,
select schemas with [procedureMeta](../../../src/contracts/rpc/meta.ts)
and expect the full inventory minus the three test paths. The production
CLI and the mock each returned 358 distinct, versioned capabilities,
with all 55 connection paths and no `test.*` entries. This extra check
covers discovery. The response counts above come from the test builds.

## Hosted commands

All four [workflow jobs](https://github.com/ryan-mf-eloy/koda/actions/runs/50098037619) succeeded on `87103ff7`. The platform rows
count the main suite. Each platform ran both S8 files, covering five
cases, and the twelve M5 schema cases. The Windows run covered the
[batch case](../../../src/core/mcp/launch/platform.test.ts#L50) that
cannot run on macOS. The contract row counts the combined suite.

| Job                                                                                        | Passed | Skipped | Real sandbox |
| ------------------------------------------------------------------------------------------ | -----: | ------: | ------------ |
| [Ubuntu](https://github.com/ryan-mf-eloy/koda/actions/runs/50098037619/job/154461864283)   |  7,009 |      21 | Active       |
| [macOS](https://github.com/ryan-mf-eloy/koda/actions/runs/50098037619/job/154461864380)    |  6,999 |      31 | Active       |
| [Windows](https://github.com/ryan-mf-eloy/koda/actions/runs/50098037619/job/154461864369)  |  6,912 |     117 | Skipped      |
| [Contract](https://github.com/ryan-mf-eloy/koda/actions/runs/50098037619/job/154461863400) |    366 |       5 | —            |

Ubuntu passed 156 Chromium and 56 Electron cases.
The step named `Real sandbox suite ran or skipped` reported active
confinement on both Unix jobs. The Windows job skips this step.
The macOS and Windows logs both list 907 test files. The single
difference in case count is the [platform parameter](../../../src/core/sandbox/sandbox.test.ts#L338)
that deduplicates the host platform and Windows. It yields two cases on
macOS and one on Windows.
The hosted contract job skipped one recovery case and three background
process cases in addition to the PWA build. Its platform prerequisites
differ from the main Ubuntu job. The local combined run passed all nine
recovery cases and all ten shell job cases. See the [integration history](integration-history.md)
for earlier failures, fixture changes and limits on historical evidence.

## Gate evidence

| Item                                  | Result on this boundary                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Criteria and verification          | [Ninety-six assignments](../m5-acceptance-evidence.md) include 91 with executed named tests. Five need a later producer. [All 71 verification lines](../../testing/verify-log.md#m5) have an outcome, including 17 unavailable here.                                                                                                                      |
| 2. Catalogue                          | The [public check](../../research/integrations/verification.md#public-recheck-on-december-17-2026) matched all six required paths across 39 account records. The release check wrote a review candidate. Scheduling, deployment, authenticated operations and the owner domain remain external.                                                           |
| 3. Composition, platforms and budgets | The [composition map](composition.md) covers upgrades, account and launch changes, resets, S8, frame tests and confidentiality checks. See the [measurements](list-performance.md#integrated-measurement-at-c7819362) for the first request, repeated samples and the misses carried to M11.                                                              |
| 4. Transports and renderer            | [361 procedures](../m5-contract-evidence.md) responded on both legs, including three test hooks. [Row 17](renderer-coverage.md) is among 24 of 32 stores covered. None of the 55 remaining service calls reads MCP or integration data.                                                                                                                   |
| 5. Corrective work                    | [Round one](../adversarial-m5-round1.md) preserves the limits of the recovered record. [Round two](../adversarial-m5-round2.md) found nine defects. [Round three](../adversarial-m5-round3.md) checked their fixes and found no blocker.                                                                                                                  |
| 6. Local verification                 | The local table records three consecutive full checks and both positive and negative bundle controls.                                                                                                                                                                                                                                                     |
| 7. Platform verification              | The linked job logs establish actual sandbox execution and the Windows skip.                                                                                                                                                                                                                                                                              |
| 8. Documents                          | The [handoff](../handoff.md), [plan](../logic-phase.pt-BR.md), [architecture](../../architecture.md), [decisions](../../spec/logic/RECONCILIATION.md), [user guide](../../../README.md) and [manual checklist](../../testing/manual-checklist.md#integration-checks-with-authorized-accounts) describe the shipped boundaries and remaining dependencies. |
