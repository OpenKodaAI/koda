# M6 adversarial review, round 2

Six readers examined `2e9e6f47` against the M5 baseline `60df5345` and against `8034eb3c`, the target
of [round one](adversarial-m6-round1.md). The first attempt at this round ran on another computer and
its notes were lost, so all six areas were read again from the repository. The readers reported
**34 distinct findings**: no blocker, 20 major and 14 minor. Another ten defects appeared while the
corrections were being reviewed and tested.

| Review area                             | Blocker | Major | Minor |
| --------------------------------------- | ------: | ----: | ----: |
| Git, worktrees and recovery             |       0 |     3 |     0 |
| Runtime ownership, identity and handoff |       0 |     5 |     3 |
| GitHub, GitLab and PostgreSQL           |       0 |     5 |     2 |
| Contract and project events             |       0 |     1 |     1 |
| Terminals and the desktop host          |       0 |     2 |     4 |
| Renderer state                          |       0 |     4 |     4 |
| Reported by the readers                 |       0 |    20 |    14 |
| Found while correcting                  |       0 |     6 |     4 |

"Red" means that a test failed on the target for the stated reason before the correction. "Read" means
that the defect was established by reading the code. The numbers refer to the
[decision log](../spec/logic/RECONCILIATION.md). Five findings are regressions from the
corrections of round one: 2U3, 2R1, 2R3, 2R5 and 2R6.

## Git, worktrees and recovery

| ID          | Failure before correction                                                                                             | Evidence | Correction and case                                                                                      |
| ----------- | --------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------- |
| 2P1 · major | A nested repository, or an untracked name with `:`, `\` or a leading `-`, stopped every run in the worktree.          | Red      | `12281c11` · R4054 · [`checkpoint-paths.test.ts`](../../src/core/code/projects/checkpoint-paths.test.ts) |
| 2P2 · major | One link, moved submodule or file replaced by a directory made the whole restore fail. `force` could not get past it. | Red      | `12281c11` · R4055 · [`checkpoint-paths.test.ts`](../../src/core/code/projects/checkpoint-paths.test.ts) |
| 2P3 · major | Rewind, discard, stash and new worktrees left Git LFS pointer text where content belonged.                            | Red      | `7241ac84` · R4051 · [`lfs-content.test.ts`](../../src/core/code/git/lfs-content.test.ts)                |

## Runtime ownership, identity and handoff

| ID          | Failure before correction                                                                                     | Evidence                    | Correction and case                                                                                            |
| ----------- | ------------------------------------------------------------------------------------------------------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------- |
| 2U1 · major | Opening Providers, or the detection five seconds after start, revoked the pending approval of a running turn. | Red                         | `0a14ed8f` · R4060 · [`m6-runtime-detection.test.ts`](../../src/core/api/compose/m6-runtime-detection.test.ts) |
| 2U2 · major | A new permission mode left an idle ACP session without resume held for good.                                  | Red                         | `6d1cd9bd` · R4061 · [`m6-acp-client.test.ts`](../../src/core/api/compose/m6-acp-client.test.ts)               |
| 2U3 · major | One missed detection left the CLI login in error and the agent without a model, also after a restart.         | Red                         | `4441d2f3` · R4062 · [`m6-runtime-detection.test.ts`](../../src/core/api/compose/m6-runtime-detection.test.ts) |
| 2U4 · major | Removing a CLI account left its signed-in process running.                                                    | Red                         | `44b30858` · R4063 · [`m6-runtime-removal.test.ts`](../../src/core/api/compose/m6-runtime-removal.test.ts)     |
| 2U5 · major | On Windows, the files that Koda's own install command writes were reported as not installed.                  | Red on a simulated platform | `235829f6` · R4064 · [`shim.test.ts`](../../src/core/runtimes/install/shim.test.ts)                            |
| 2U6 · minor | Only Claude had a recognised sign-out during a session.                                                       | Read                        | `c2ceb8be` · R4065 · [`events-quota.test.ts`](../../src/core/runtimes/adapters/events-quota.test.ts)           |
| 2U7 · minor | The probe listed ACP models that the session then never set.                                                  | Read                        | `0d7ac239` · R4066 · [`acp-session.test.ts`](../../src/core/runtimes/adapters/acp-session.test.ts)             |
| 2U8 · minor | The search path came from bash for a user with another shell.                                                 | Read                        | `7f3959d6` · R4067 · [`login-shell.test.ts`](../../src/core/api/compose/login-shell.test.ts)                   |

## GitHub, GitLab and PostgreSQL

| ID          | Failure before correction                                                                                | Evidence                     | Correction and case                                                                          |
| ----------- | -------------------------------------------------------------------------------------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------- |
| 2F1 · major | A write that ended without a clear refusal, such as a merge while offline, could never be sent again.    | Red                          | `cf9d9980`, `3e360354` · R4070 · [`receipts.test.ts`](../../src/core/forge/receipts.test.ts) |
| 2F2 · major | Pull, issue and pipeline lists failed in a repository with more than 3,000 entries.                      | Red                          | `d9ad6404` · R4071 · [`lists.test.ts`](../../src/core/forge/lists.test.ts)                   |
| 2F3 · major | PostgreSQL results came four rows for each round trip and were always read to the end.                   | Red (round trips)            | `33a21031` · R4072 · [`peer.test.ts`](../../src/core/provider-net/postgres/peer.test.ts)     |
| 2F4 · major | The second page of a GitLab list was refused as another host when its link repeated declared parameters. | Red against the assumed link | `9d5a0d68` · R4075 · [`pages.test.ts`](../../src/core/forge/pages.test.ts)                   |
| 2F5 · major | "Re-run all" on GitLab retried some jobs and then reported a missing scope.                              | Red against the assumed 403  | `9c73bc7f` · R4073, R4074 · [`retries.test.ts`](../../src/core/forge/retries.test.ts)        |
| 2F6 · minor | A commit that a server with translated messages rejected was reported as an unknown outcome.             | Red                          | `a55784f4` · R4076 · [`peer.test.ts`](../../src/core/provider-net/postgres/peer.test.ts)     |
| 2F7 · minor | "Fix" on a failed status or on the check of another app always failed.                                   | Red                          | `e0e60aee` · R4077 · [`check-logs.test.ts`](../../src/core/forge/check-logs.test.ts)         |

## Contract and project events

| ID          | Failure before correction                                                                                          | Evidence | Correction and case                                                                                        |
| ----------- | ------------------------------------------------------------------------------------------------------------------ | -------- | ---------------------------------------------------------------------------------------------------------- |
| 2C1 · major | Fetch, commit and stash were refused in a project that only inherited the default Git profile of another provider. | Red      | `b69187d4` · R4052 · [`m6-project-default.test.ts`](../../src/core/api/compose/m6-project-default.test.ts) |
| 2C2 · minor | After an account was disconnected, the project list kept showing its pull and checks.                              | Red      | `6e25aaed` · R4053 · [`m6-project-account.test.ts`](../../src/core/api/compose/m6-project-account.test.ts) |

## Terminals and the desktop host

| ID          | Failure before correction                                                                                     | Evidence | Correction and case                                                                                                   |
| ----------- | ------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------- |
| 2T1 · major | The last output disappeared, with exit code 0, when a process ended while its terminal was paused.            | Red      | `8886e404` · R4080 · [`pty-exit.test.ts`](../../src/core/host/pty-exit.test.ts)                                       |
| 2T2 · major | Kill, Close and quit left background jobs running with their port and their folder.                           | Red      | `8886e404` · R4081 · [`pty.test.ts`](../../src/core/host/pty.test.ts)                                                 |
| 2T3 · minor | A pending Close confirmation could close a shell that another window had just restarted.                      | Red      | `99ee60ca` · R4082 · [`CloseTerminal.test.tsx`](../../src/renderer/src/features/code/terminal/CloseTerminal.test.tsx) |
| 2T4 · minor | On Windows, a reused PID could give a terminal the port of another program.                                   | Read     | `6dbbc5c6` · R4084 · [`terminal-listeners.test.ts`](../../src/core/workspace/local/terminal-listeners.test.ts)        |
| 2T5 · minor | Ending a ConPTY uses `child_process.fork`, which stops working when the packaged build turns `RunAsNode` off. | Read     | R4085. Assigned to M11, before the fuse changes.                                                                      |
| 2T6 · minor | A link in terminal output showed an English prompt and then opened nothing.                                   | Read     | `99ee60ca` · R4083 · [`TerminalLink.test.tsx`](../../src/renderer/src/features/code/terminal/TerminalLink.test.tsx)   |

## Renderer state

| ID          | Failure before correction                                                                            | Evidence | Correction and case                                                                                                       |
| ----------- | ---------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------- |
| 2R1 · major | A thread resolved by someone else erased the reply being typed.                                      | Red      | `beecd665` · R4091 · [`ReviewUpdates.test.tsx`](../../src/renderer/src/features/code/pulls/ReviewUpdates.test.tsx)        |
| 2R2 · major | A failed background refresh replaced the page and lost the review comment or the pull request draft. | Red      | `aec220c7` · R4090 · [`failed-refresh.test.tsx`](../../src/renderer/src/features/code/failed-refresh.test.tsx)            |
| 2R3 · major | A pipeline update reset the selected job and restarted its log.                                      | Red      | `a64e50af` · R4092 · [`PipelineDetail.test.tsx`](../../src/renderer/src/features/code/pipelines/PipelineDetail.test.tsx)  |
| 2R4 · major | Discard was offered on staged rows, where it failed or removed other changes.                        | Red      | `4486e9a1` · R4093 · [`discard.test.tsx`](../../src/renderer/src/features/code/changes/discard.test.tsx)                  |
| 2R5 · minor | The pull request form disappeared while the lists refreshed.                                         | Red      | `0c6cf4ab` · R4094 · [`WorktreePull.test.tsx`](../../src/renderer/src/features/code/changes/WorktreePull.test.tsx)        |
| 2R6 · minor | An update during the first read could show "Coming soon" for an existing conversation.               | Red      | `9d90b1d6` · R4095 · [`read.test.ts`](../../src/renderer/src/services/data/read.test.ts)                                  |
| 2R7 · minor | A pull from a fork was taken as the pull of a local branch with the same name.                       | Read     | `ce3e3428` · R4057 · [`activity.test.ts`](../../src/core/code/projects/activity.test.ts)                                  |
| 2R8 · minor | The session panel showed a truncated change list as an exact count.                                  | Read     | `e12f886a` · R4096 · [`SessionChanges.test.tsx`](../../src/renderer/src/features/chat/components/SessionChanges.test.tsx) |

## Found while correcting

| ID           | Failure before correction                                                                                                     | Correction and case                                                                                               |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| 2X1 · major  | After Git LFS wrote its format key, every following Git command asked for trust again.                                        | `9b11ec7c` · R4056 · [`lfs-content.test.ts`](../../src/core/code/git/lfs-content.test.ts)                         |
| 2X2 · major  | A file that Git cannot read stopped every run and reported that the folder was not a repository.                              | `3f4ec1a8` · R4058 · [`checkpoint-paths.test.ts`](../../src/core/code/projects/checkpoint-paths.test.ts)          |
| 2X3 · major  | An SSH clone, fetch or push had seven seconds in total. A longer one failed and blamed the key.                               | `2a1ab646` · R4086 · [`transfer.test.ts`](../../src/core/code/git/transfer.test.ts)                               |
| 2X4 · major  | Without a connection, or with a branch that was never pushed, SSH reported a key problem and no worktree could be created.    | `2a1ab646` · R4087 · [`failures.test.ts`](../../src/core/code/git/failures.test.ts)                               |
| 2X5 · minor  | A leftover lock file had no message of its own.                                                                               | `2a1ab646` · R4088 · [`failures.test.ts`](../../src/core/code/git/failures.test.ts)                               |
| 2X6 · minor  | The rewind dialog described only folders outside Git.                                                                         | `840bfcec` · R4059                                                                                                |
| 2X7 · minor  | Files outside a checkpoint were stored, but a restore did not name them.                                                      | `f33982ee` · R4068 · [`git.test.ts`](../../src/core/engine/checkpoints/git.test.ts)                               |
| 2X8 · minor  | Home showed the uncommitted files of a truncated list as an exact number.                                                     | `3f0cb7f9` · R4097 · [`GitSection.test.tsx`](../../src/renderer/src/features/home/components/GitSection.test.tsx) |
| 2X9 · major  | A checkpoint missed an edit of the same length made in the second of the last commit. The Ubuntu job of `f33982ee` showed it. | `43653630` · R4139 · [`checkpoint-paths.test.ts`](../../src/core/code/projects/checkpoint-paths.test.ts)          |
| 2X10 · major | Bitbucket refused every pull request list, because Koda asked for 100 entries for each page and that endpoint allows 50.      | `b0dc19c4` · R4078 · [`pages.test.ts`](../../src/core/forge/pages.test.ts)                                        |

Three corrections preceded the round. `398e17c8` (R4048) absorbs the asynchronous pipe error that
stopped a Windows CI job. `2e9e6f47` (R4049) sends a bare GitHub number to the job endpoint, as the
specification says. `d80802ea` (R4050) removes three full reads from each idle tick.

## Replay of round one

Round one recorded seven reproduction runs with 233 cases. Their logs stayed on the other computer.
The 35 regression files that came from round one were therefore run again on both revisions.

| Revision                 | Files | Passed | Failed | Not loaded |
| ------------------------ | ----: | -----: | -----: | ---------: |
| `8034eb3c`, before       |    35 |     72 |     86 |          1 |
| `2a1ab646`, with round 2 |    35 |    181 |      0 |          0 |

On the older revision `checkpoint-rules.test.ts` cannot load, because it imports a function that the
correction added. The replay covers 181 cases in place of the original 233. The files have changed
since, so the two totals are not comparable.

Of the 45 corrections of round one, the readers confirmed 37. U2, U3, F8, C1 and T4 still had an open
neighbour, which the rows above close. P5 and R1 were outside the files the readers opened, and their
regressions pass in the replay. R8 holds only while the pull page stays open.

## Limits

- No reader used a real vendor account, a real CLI, a real PostgreSQL server, macOS or Windows. The
  Windows rows depend on the CI job of the published revision.
- 2F4 and 2F5 depend on the format that GitLab uses for page links and for refused retries. No real
  GitLab server confirmed it. The corrections also hold if the format differs.
- The page size of 2X10 comes from two answers in the public Atlassian forum, not from the
  API reference.
- A job log over 10 MiB is refused as too large. Its last lines are not shown.
- The Codex code for an expired login (2U6) comes from its published types. Check it against the real
  CLI in the [manual checklist](../testing/manual-checklist.md).
- Not read by anyone in this round: `src/core/runtimes/policy/` beyond a search, `src/preload/`, the
  crash recovery of `src/main/`, the native attachment paths, and most of the renderer simulator.
- Left as they are, with low impact: a file whose name starts with `-` can be captured but not staged
  from the panel. A definitive refusal of automatic merge is forgotten when the pull page is opened
  again. The identity above the commit button gives way to Retry when its refresh fails.
- The readers did not trace whether an account that disappears and returns can reuse an old cleanup
  notice. Removal still requires a clean checkout at the merged revision.

Round three may only verify blockers. This round found none.
