# M7 and M8 exit evidence

M7 and M8 were built on one branch and share this record. It applies to
[`c5687caa`](https://github.com/ryan-mf-eloy/koda/actions/runs/52667900227), the published head of the branch.

## Local commands

A hosted Linux x86-64 container with four processors and 15 GB of memory ran every command, one at a
time, with Node 22.24.0, pnpm 10.28.0 and `CI=1`. The commands had no variables of an agent session
or a proxy. Bubblewrap was active. The first row and the others ran on different revisions, because
corrections arrived between them. The hosted jobs below ran everything again on the revision of this
record.

| Command or check                                            | Revision   | Result                                             | Seconds |
| ----------------------------------------------------------- | ---------- | -------------------------------------------------- | ------: |
| The steps of `pnpm check` and `pnpm format:check`           | `30f3b304` | 10,858 passed, 48 skipped                          |   8,625 |
| `pnpm build`                                                | `2bc67845` | Passed                                             |       5 |
| `node --experimental-strip-types scripts/release-bundle.ts` | `2bc67845` | Production bundles accepted                        |       1 |
| `pnpm test:contract`                                        | `2bc67845` | Passed                                             |      32 |
| `pnpm test:contract:real` with the matrix reporter          | `2c3459d7` | 536 passed, 1 skipped                              |     391 |
| `pnpm e2e --trace off`                                      | `2bc67845` | 242 passed, 1 failed, corrected                    |     389 |
| `xvfb-run -a pnpm e2e:electron --trace off`                 | `2bc67845` | 59 passed, 1 skipped                               |     372 |
| `pnpm spec:coverage --report`                               | `c5687caa` | 1,052 named, two checklist entries and 306 missing |       2 |

The first row ran the steps of `pnpm check` as separate processes, one test worker each, while other
work used the machine. That is why it took two hours and not twenty minutes.

Two commands found something at this gate. The first contract run left 21 procedures without an
answer that counts. A new suite asks them, and two real differences between the Core and its document
were corrected (R4734, R4735). The browser test that failed read the bill of today a few minutes
after midnight; it has its own clock now, and its five cases passed.

## Hosted commands

| Job                                                                                        | Passed | Skipped | Real sandbox |
| ------------------------------------------------------------------------------------------ | -----: | ------: | ------------ |
| [Ubuntu](https://github.com/ryan-mf-eloy/koda/actions/runs/52667900227/job/162991793906)   | 10,869 |      47 | Active       |
| [macOS](https://github.com/ryan-mf-eloy/koda/actions/runs/52667900227/job/162991793705)    | 10,857 |      59 | Active       |
| [Windows](https://github.com/ryan-mf-eloy/koda/actions/runs/52667900227/job/162991793365)  | 10,673 |     241 | Skipped      |
| [Contract](https://github.com/ryan-mf-eloy/koda/actions/runs/52667900227/job/162991793842) |    532 |       5 | —            |

Ubuntu also passed 243 Chromium cases with one skipped and 59 Electron cases. The contract row counts
the combined run. The same job runs the mock alone first, with 277 passed and 260 skipped. A confined
command needs WSL on Windows, so the sandbox step does not run there.

Four earlier revisions failed, and each failure led to a correction and not to a retry:

- [`e9157a2c`](https://github.com/ryan-mf-eloy/koda/actions/runs/52643425218) was the first run of these
  milestones on Windows, with 15 failures there and two on Ubuntu. A new worktree was refused without
  a network (R4834), and the first question to PowerShell took longer than a pass may (R4839).
- [`f5a5b6bf`](https://github.com/ryan-mf-eloy/koda/actions/runs/52653567887) stopped at the criteria check,
  because a skipped test was declared where the check does not read it.
- [`5339a069`](https://github.com/ryan-mf-eloy/koda/actions/runs/52656003856) had one failure on Ubuntu, two on
  macOS and seven on Windows. Two of the seven showed a defect of the product: in PowerShell a comma
  binds more tightly than a plus, so every row of the process table had one field too many and none
  was read. The status bar of Windows would have shown no memory, processor or process. The other
  failures were tests that did not wait for a slow machine.

## Gate evidence

| Item                         | Result on this boundary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Inventory and documents   | Contract 0.9.0 has 553 production procedures and three test hooks: 95 came with M7 and 12 with M8. M7 added 12 migrations and M8 three. ADRs [0186](../../adr/0186-work-module-and-event-consumers.md), [0187](../../adr/0187-one-port-to-start-work.md), [0188](../../adr/0188-cron-without-a-library.md), [0190](../../adr/0190-reader-threads.md) and [0195](../../adr/0195-native-type-check.md) are new. The catalogues have 240 events and 506 error codes, and the [decision log](../../spec/logic/RECONCILIATION.md) has 385 entries of these milestones. |
| 2. Criteria and verification | [All 239 assignments](../m7-acceptance-evidence.md), 207 of M7 and 32 of M8, have named tests, with 539 declarations. Its table of open parts names what waits for a real host, a paired device or an account of the owner. The [verification references](../../testing/verify-log.md) of both milestones have an outcome.                                                                                                                                                                                                                                        |
| 3. Transports and renderer   | [Each of the 556 paths](../m7-contract-evidence.md) answered on both legs. Of the 553 production paths 426 returned data on both sides, 69 only on the mock, and 58 refused on both with a typed error. The renderer has 32 of 32 stores of [L30 §5.9](../../spec/logic/L30-renderer-data-layer.md) on Core data or device state. The legacy service layer is gone. One call of `useResource` is left, in the chat page, and it reads the Core.                                                                                                                   |
| 4. Composed scenarios        | The tests drive the listener, the scheduler, local peers of GitHub, GitLab, Linear, Jira, Slack, Telegram, Discord and WhatsApp, a temporary Git repository and a second database as a host. The report is compared with the ledger by purpose and model in [`m8-usage.test.ts`](../../../src/core/api/compose/m8-usage.test.ts). The [measurements](measurements.md) keep one miss: a search for the words of 10,000 titles took 60 to 65 ms at p95 against 50 ms. M11 moves the search to a reader thread.                                                      |
| 5. Corrective work           | M7: [round one](../adversarial-m7.md) found 40 defects, with 1 blocker, 16 major and 23 minor, round two 7, and 11 came up while correcting. M8: [round one](../adversarial-m8.md) found 14 and round two 4. Each has a regression. No blocker was left for a third round. The gate itself found the six defects named above and in the next section.                                                                                                                                                                                                             |
| 6. Local verification        | The first table.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 7. Platform verification     | The second table.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 8. Documents                 | The [handoff](../handoff.md), the [phase plan](../logic-phase.pt-BR.md) and the [manual checklist](../../testing/manual-checklist.md) describe this boundary.                                                                                                                                                                                                                                                                                                                                                                                                     |

## Defects that the gate found

- An HTTPS answer that took longer than 10 seconds was cut off by the proxy of a confined command
  (R4840). It was there since M3.
- The person's name never reached the prompt, so an agent did not know whom it worked for.
- A search for words that occur in every title took 193 ms at p95.
- The worktree without a network, the first question to PowerShell and the process table of Windows,
  as above.

## Not verified here

- An account at a vendor. Every peer was local, and no test wrote to a real service.
- The wake entry of the system, the badge and a notification on a desktop of a person. The jobs run
  the tests of the bridges.
- A real host. Hosts are a second database here, and M10 repeats these cases.
- A change of the time zone of the machine on macOS and Windows.
- A signed or packaged application. M11 owns both.
- Known limits with low impact are in the review records of [M7](../adversarial-m7.md) and
  [M8](../adversarial-m8.md).

The later producers of [M7](../m7-work-breakdown.md#53-retests-and-later-producers) keep their retests.
