# M6 exit evidence

These results apply to [`d522c49c`](https://github.com/ryan-mf-eloy/koda/actions/runs/52446100942), the published head of
the branch.

## Local commands

A hosted Linux x86-64 container with four processors and 15 GB of memory ran every command, one at a
time, with Node 22.24.0, pnpm 10.28.0 and `CI=1`. The commands had no variables of an agent session
or a proxy. Bubblewrap was active. Each command exited with status zero. Durations include the build
steps.

| Command or check                                            | Result                                           | Seconds |
| ----------------------------------------------------------- | ------------------------------------------------ | ------: |
| The steps of `pnpm check` and `pnpm format:check`           | 9,055 passed, 40 skipped                         |   1,191 |
| `pnpm build`                                                | Passed                                           |       3 |
| `node --experimental-strip-types scripts/release-bundle.ts` | Production bundles accepted                      |       1 |
| `pnpm test:contract`                                        | 216 passed, 198 skipped                          |      23 |
| `pnpm test:contract:real` with the matrix reporter          | 413 passed, 1 skipped                            |     289 |
| `pnpm e2e --trace off`                                      | 162 passed                                       |     269 |
| `xvfb-run -a pnpm e2e:electron --trace off`                 | 59 passed, 1 skipped                             |     310 |
| `pnpm spec:coverage --report`                               | 813 named, two checklist entries and 545 missing |       2 |

The first row ran the steps of `pnpm check` as separate processes, up to four at a time with one test
worker each: three type checks, lint, the call-site list, the coverage floor, the format check and
17 parts of the unit tests. A separate run of each part gives the same total. The
hosted Ubuntu job ran `pnpm check` as one command on the same revision.

The 40 skipped cases are the measurements that need a flag, the cases of other operating systems, the
suites for an isolated PostgreSQL server or SSH host and one listener case. The hosted Ubuntu job
skipped 38. The single skipped contract case is the [PWA build](../../../test/contract/renderer-meta.contract.ts),
due in M10. The browser count includes the [accessibility passes](../../../e2e/a11y.spec.ts).

The three consecutive checks of earlier gates did not run here. Merges before this gate have their
own [check records](integration-history.md), and the final delivery repeats the three runs.

## Hosted commands

| Job                                                                                        | Passed | Skipped | Real sandbox |
| ------------------------------------------------------------------------------------------ | -----: | ------: | ------------ |
| [Ubuntu](https://github.com/ryan-mf-eloy/koda/actions/runs/52446100942/job/162240584118)   |  9,057 |      38 | Active       |
| [macOS](https://github.com/ryan-mf-eloy/koda/actions/runs/52446100942/job/162240584157)    |  9,047 |      48 | Active       |
| [Windows](https://github.com/ryan-mf-eloy/koda/actions/runs/52446100942/job/162240584152)  |  8,871 |     222 | Skipped      |
| [Contract](https://github.com/ryan-mf-eloy/koda/actions/runs/52446100942/job/162240583855) |    409 |       5 | —            |

Ubuntu also passed 162 Chromium cases with one skipped and 59 Electron cases. The contract row counts
the combined run. The same job runs the mock alone first, with 215 passed and 199 skipped. Windows
ran the junction case and the four [real terminal cases](../../../src/core/host/pty.test.ts), which request ConPTY. A
confined command needs WSL there, so the sandbox step does not run.

Two earlier revisions of this gate failed and led to corrections, not to retries. On
[`f33982ee`](https://github.com/ryan-mf-eloy/koda/actions/runs/52436308580) Ubuntu had one failure and Windows three. A test
that measured an ACP deadline with a real process and an unhandled `EPIPE` had failed Windows before.
The [decision log](../../spec/logic/RECONCILIATION.md) has the causes from R4007 on.

## Gate evidence

| Item                         | Result on this boundary                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Inventory and documents   | Contract 0.7.0 has 446 production procedures and three test hooks. M6 added [14 migrations](../../spec/logic/L02-storage.md#54-migrations), 47 ADRs up to [0185](../../adr/0185-pipeline-explanation-identity.md) and 471 entries in the [decision log](../../spec/logic/RECONCILIATION.md). The logic chapters and the [architecture](../../architecture.md) describe the shipped ports.                                              |
| 2. Criteria and verification | [104 of the 107 assignments](../m6-acceptance-evidence.md) have named tests, with 828 declarations. L20 AC 34, 35 and 41 need the remote transport of M10. The [nine verification references](../../testing/verify-log.md) have an outcome: two by execution, three against the pinned Git snapshot and four in source or vendor documentation. No live vendor account took part.                                                      |
| 3. Transports and renderer   | [Each of the 449 paths](../m6-contract-evidence.md) answered on both legs. The Core returned data on 356 production paths and a typed refusal on 90. The mock returned data on 423. Of the 88 paths of M6, 53 returned data on both sides. The renderer has [27 of 32 stores](renderer.md) on Core data or device state, and none of the 20 remaining legacy reads belongs to M6.                                                      |
| 4. Real processes            | The composed tests drive real Git, PTY and MCP processes and local peers of the CLI protocols, GitHub and GitLab. See the [runtime](runtimes.md), [local](local-integration.md) and [platform](platforms.md) records, which include two TLS PostgreSQL servers. The [measurements](measurements.md) keep one miss: status of 1,000 files on macOS took 587 ms at p95 against 150 ms. Linux met it. M11 repeats it on release hardware. |
| 5. Corrective work           | [Round one](../adversarial-m6-round1.md) found 45 defects: 2 blockers, 35 major and 8 minor. [Round two](../adversarial-m6-round2.md) found 34, with 20 major and 14 minor, and ten more while correcting. Each has a regression. Round two left no blocker to verify, so round three had nothing to do. The regressions of round one gave 72 passed and 86 failed before the corrections and 181 passed after.                        |
| 6. Local verification        | The first table.                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 7. Platform verification     | The second table.                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 8. Documents                 | The [handoff](../handoff.md), the [phase plan](../logic-phase.pt-BR.md) and the [manual checklist](../../testing/manual-checklist.md#code-terminals-and-installed-clis) describe this boundary.                                                                                                                                                                                                                                        |

## Not verified here

- An authenticated GitHub, GitLab, Claude, Codex, Copilot or Grok account. The peers were local.
- A signed or packaged application. M11 owns both.
- The local logs from before the change of computer. A number in the older reports without a link to
  CI or to a file in this repository cannot be checked again.
- Known limits with low impact are in [round two](../adversarial-m6-round2.md#limits).

The [later producers](../m6-work-breakdown.md#53-later-producers-and-retests) keep their retests.
