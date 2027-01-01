# M6 adversarial review, round 1

Six reviewers examined `8034eb3c` against the M5 baseline `60df5345`. They reported **46 observations**. The two blockers could lose user files when capturing or restoring a Git checkpoint. C3 and P7 describe the same selection of a cached pull, so the 46 observations describe **45 separate defects**. The counts below keep both original IDs.

| Review area                             | Blocker | Major | Minor |
| --------------------------------------- | ------- | ----- | ----- |
| Git, worktrees and recovery             | 2       | 6     | 0     |
| Contract and project events             | 0       | 4     | 2     |
| GitHub, GitLab and PostgreSQL           | 0       | 6     | 2     |
| Terminals and the desktop host          | 0       | 7     | 1     |
| Runtime ownership, identity and handoff | 0       | 7     | 1     |
| Renderer state                          | 0       | 6     | 2     |
| Reports                                 | 2       | 36    | 8     |
| Distinct defects                        | 2       | 35    | 8     |

Each row names a failing run in [the reproduction record](#reproduction-record), its correction, a regression test and the corresponding [decision](../spec/logic/RECONCILIATION.md). Where two components were needed, the table links one representative test. The [integration checks](m6-reports/integration-history.md) are the evidence for the combined code. Counts from overlapping commands must not be added.

The measurements use disposable repositories, test databases, local protocol peers and simulated vendor replies. The browser tests call production components with controlled inputs. No signed application or authenticated vendor account is implied.

## Git, worktrees and recovery

| ID           | Failure before correction                                                                       | Required behavior                                                                                                                                                    | Revisions and decisions | Cases                                                                                           |
| ------------ | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------- |
| P1 · blocker | An existing ignored file could be deleted by rewind after its ignore rule changed.              | Preserve the start exclusions, including oversized files, in the private checkpoint. Check both object formats and changes to the ignore rules.                      | `fff9f422` · R3962      | B2 · [`checkpoint-rules.test.ts`](../../src/core/code/projects/checkpoint-rules.test.ts)        |
| P2 · blocker | Popping a stash while a driver was stopping could put a user file inside the final checkpoint.  | Reserve the writer before waiting for exit. Hold it through checkpoint capture, including the unsuccessful paths.                                                    | `d03adb2c` · R3960      | B1 · [`m6-code-writers.test.ts`](../../src/core/api/compose/m6-code-writers.test.ts)            |
| P3 · major   | Clearing a session during rewind could leave the files restored under a different active chain. | Block competing clear and deletion operations while the maintenance owner restores the files and active chain.                                                       | `d03adb2c` · R3961      | B1 · [`m6-code-writers.test.ts`](../../src/core/api/compose/m6-code-writers.test.ts)            |
| P4 · major   | Returning to the original account could reuse an old removal notice.                            | Start a full new warning period after a selection change. Recheck the current merge, checkout and warning after the archive hook.                                    | `8918c589` · R3983      | B16 · [`m6-project-retention.test.ts`](../../src/core/api/compose/m6-project-retention.test.ts) |
| P5 · major   | Unstaging a renamed file kept its original deletion in the index.                               | Send both the previous and current paths for renamed files. Preserve unrelated staged changes.                                                                       | `de1c9d3b` · R3985      | B17 · [`rename.test.tsx`](../../src/renderer/src/features/code/changes/rename.test.tsx)         |
| P6 · major   | An unchanged CRLF file could conflict with its normalized Git blob.                             | Use the path-aware conversion for Git comparison and keep the confirmation bound to exact workspace bytes. Repeat after restart.                                     | `fff9f422` · R3963      | B2, B3 · [`m6-code-rewind.test.ts`](../../src/core/api/compose/m6-code-rewind.test.ts)          |
| P7 · major   | The worktree could show a pull and checks from a different account or endpoint.                 | Scope the lookup to the selected account and endpoint. Use the original pull number when present and the source branch otherwise. Derive checks from that same pull. | `89ccbdc1` · R3981      | B15, B18 · [`m6-project-pull.test.ts`](../../src/core/api/compose/m6-project-pull.test.ts)      |
| P8 · major   | A rejected non-fast-forward push appeared to be a network or login failure.                     | Identify the Git rejection, preserve the working state and check the refusal on two disposable repositories.                                                         | `6587bf3f` · R3984      | B19 · [`panel-push.test.ts`](../../src/core/code/projects/panel-push.test.ts)                   |

P1 and P6 include SHA-1 and SHA-256 checks. P4 exercises a real archive after a complete new warning interval. The test kept its disposable account connected and checked both the SQL row and checkout directory. A separate mutation reinstated the old lookup and reproduced the bad outcome. The earlier experiment that looked for a transient notification in a durable table is excluded. P5 checks the request in the renderer and the index on disk.

## Contract and project events

| ID         | Failure before correction                                                                  | Required behavior                                                                                                                                        | Revisions and decisions               | Cases                                                                                        |
| ---------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------- |
| C1 · major | A GitLab project could not open under an inherited GitHub default.                         | Resolve the host account independently when the default is incompatible. Keep rejection for an explicitly incompatible assignment.                       | `f9221322` · R3980                    | B15 · [`m6-project-default.test.ts`](../../src/core/api/compose/m6-project-default.test.ts)  |
| C2 · major | An open project stayed stale after a session, run or pull changed without a Git write.     | Publish the affected project and worktree changes after commit. Exercise the same updates in the simulator and leave other projects untouched.           | `763b8d57` · R4000                    | B10, B12 · [`m6-project-feed.test.ts`](../../src/core/api/compose/m6-project-feed.test.ts)   |
| C3 · major | Changing the endpoint or account could expose another pull on a branch with the same name. | See P7. The two reports refer to the same cached pull selection.                                                                                         | `89ccbdc1` · R3981                    | B15, B18 · [`m6-project-pull.test.ts`](../../src/core/api/compose/m6-project-pull.test.ts)   |
| C4 · major | A 497th ACP registration made the list exceed its 500-entry schema.                        | Reserve space for the four built-in installations. Reject the extra registration within the transaction, including when it reuses a provider connection. | `f4b1fe10` · R3940                    | B5 · [`m6-acp-registration.test.ts`](../../src/core/api/compose/m6-acp-registration.test.ts) |
| C5 · minor | Cancelled checks could look successful or merely pending.                                  | Count cancellation as failure in the worktree and live event. Wait for all jobs to finish before recording a final result.                               | `89ccbdc1`, `f92968cd` · R3982, R4028 | B15, B26 · [`m6-project-pull.test.ts`](../../src/core/api/compose/m6-project-pull.test.ts)   |
| C6 · minor | Choosing an unsupported CLI could displace a valid executable.                             | Check support before storing the chosen path. Retain the prior selection if verification fails.                                                          | `f4b1fe10` · R3941                    | B5 · [`m6-code.test.ts`](../../src/core/api/compose/m6-code.test.ts)                         |

## GitHub, GitLab and PostgreSQL

| ID         | Failure before correction                                                              | Required behavior                                                                                                                                                                           | Revisions and decisions               | Cases                                                                                             |
| ---------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------- |
| F1 · major | An expired account stayed connected after an authenticated request failed.             | Confirm the account failure with an identity probe. Record expiry and pause the affected agent for reconnection only when the evidence supports it.                                         | `d960f2ff` · R4020                    | B21 · [`m6-forge-reconnect.test.ts`](../../src/core/api/compose/m6-forge-reconnect.test.ts)       |
| F2 · major | Updating a pipeline during the first retry prevented retrying the second selected job. | Bind retries to the selected failed jobs and the original pipeline. Exclude cancellations and unrelated work.                                                                               | `081337b2` · R4021                    | B20 · [`agent-pipelines.test.ts`](../../src/core/forge/agent-pipelines.test.ts)                   |
| F3 · major | An archived author prevented feedback reaching an eligible reviewer.                   | Resolve an active author, configured reviewer or eligible session participant in order. Refuse delivery if nobody qualifies.                                                                | `9b1bc95c` · R4022                    | B20, B22, B23 · [`m6-pull-feedback.test.ts`](../../src/core/api/compose/m6-pull-feedback.test.ts) |
| F4 · major | A job trace could come from a different pipeline or commit.                            | Confirm the job parent and commit before fetching logs for explanation or repair.                                                                                                           | `0be9de78`, `dc95eed9` · R4023        | B20 · [`m6-gitlab-logs.test.ts`](../../src/core/api/compose/m6-gitlab-logs.test.ts)               |
| F5 · major | A moving merge base or source branch could attach an earlier diff to a later review.   | Check the complete review revision on both sides of the diff read. Discard a stale result.                                                                                                  | `95ffcc02` · R4024                    | B20 · [`agent-diff.test.ts`](../../src/core/forge/agent-diff.test.ts)                             |
| F6 · major | Refreshing the list could erase previously loaded comments and checks.                 | Retain compatible detail across matching summaries and discard it when the revision changes. Preserve the newly confirmed review even when the local timeline already contains 50 comments. | `d31977b6`, `db16bb9b` · R4025, R4029 | B20, B28 · [`agent-summary.test.ts`](../../src/core/forge/agent-summary.test.ts)                  |
| F7 · minor | The 101st GitHub review thread could lose its identifier and actions.                  | Continue through the returned pages while matching review threads. Bound repeated cursors.                                                                                                  | `e7bbb094` · R4026                    | B20 · [`review-pages.test.ts`](../../src/core/forge/review-pages.test.ts)                         |
| F8 · minor | A definitive rejection of COMMIT was reported as an unknown result.                    | Distinguish a server refusal from a lost acknowledgement. Preserve uncertainty after disconnection or an ambiguous server response.                                                         | `976aa0b8` · R4027                    | B20 · [`peer.test.ts`](../../src/core/provider-net/postgres/peer.test.ts)                         |

## Terminals and the desktop host

| ID         | Failure before correction                                                          | Required behavior                                                                                | Revisions and decisions | Cases                                                                                                       |
| ---------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ----------------------- | ----------------------------------------------------------------------------------------------------------- |
| T1 · major | A truncated replay could replace the last usable terminal display after host loss. | Keep the last complete checkpoint if the current capture cannot produce a valid screen.          | `0183b8c9` · R3906      | B4 · [`m6-terminal-lifetime.test.ts`](../../src/core/api/compose/m6-terminal-lifetime.test.ts)              |
| T2 · major | An abandoned shell launch could reach a replacement host.                          | Cancel pending creation or restart before posting, and detach an unused bridge.                  | `0183b8c9` · R3904      | B4 · [`m6-terminal-lifetime.test.ts`](../../src/core/api/compose/m6-terminal-lifetime.test.ts)              |
| T3 · major | An exit racing a resize could lose the final output and successful exit code.      | Drain the ConPTY output and preserve the exit result when the process already ended.             | `b581cc02` · R3900      | B4 · [`pty-drain.test.ts`](../../src/core/host/pty-drain.test.ts)                                           |
| T4 · major | A stale confirmation could stop a shell just restarted in another window.          | Dismiss the confirmation on generation change. Require a new decision for the replacement shell. | `256be329` · R3903      | B4 · [`TerminalSessions.test.tsx`](../../src/renderer/src/features/code/terminal/TerminalSessions.test.tsx) |
| T5 · major | A pending capture kept an exited terminal in the process and port counts.          | Release process ownership at exit independently of screen persistence.                           | `0183b8c9` · R3907      | B4 · [`m6-terminal-lifetime.test.ts`](../../src/core/api/compose/m6-terminal-lifetime.test.ts)              |
| T6 · major | An absent exit code could interrupt all terminals on the same channel.             | Report an unknown code as null and keep unrelated sessions attached.                             | `b581cc02` · R3901      | B4 · [`pty-drain.test.ts`](../../src/core/host/pty-drain.test.ts)                                           |
| T7 · major | An undelivered write or resize was acknowledged.                                   | Reject a refused send and coordinate cleanup with the owning generation.                         | `0183b8c9` · R3905      | B4 · [`m6-terminal-lifetime.test.ts`](../../src/core/api/compose/m6-terminal-lifetime.test.ts)              |
| T8 · minor | Each host restart retained another observer on an open window.                     | Release the window subscriptions on host replacement and window close.                           | `c3124ca1` · R3902      | B4 · [`pty-supervisor.test.ts`](../../src/main/pty-supervisor.test.ts)                                      |

T3 and T6 use controlled host events. Native ConPTY and junction evidence is reported separately in [platform checks](m6-reports/platforms.md). The local exit control for T5 observes one process going to zero. R4003 keeps the multi-host count in L22 AC 27 with M10.

## Runtime ownership, identity and handoff

| ID         | Failure before correction                                                                 | Required behavior                                                                                                                             | Revisions and decisions               | Cases                                                                                                               |
| ---------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| U1 · major | Two agents in one channel could not keep independent file leases and child registrations. | Key each lease by the active member and each registration by its process. Verify partial startup and exit without affecting the other member. | `a1044a14`, `555a97c4` · R3922, R3947 | B5, B6, B9, B11 · [`m6-runtime-files-channel.test.ts`](../../src/core/api/compose/m6-runtime-files-channel.test.ts) |
| U2 · major | A model change could stall an idle ACP session without resume.                            | Transfer to a new session before an incompatible switch. Recheck which model the peer actually selected.                                      | `d1c98a38` · R3921                    | B6 · [`m6-acp-client.test.ts`](../../src/core/api/compose/m6-acp-client.test.ts)                                    |
| U3 · major | A confirmed CLI sign-out appeared as a protocol failure and the account stayed usable.    | Record confirmed sign-out, propagate the account change and preserve unrelated failures.                                                      | `77e005e6` · R3944                    | B5, B7 · [`m6-runtime-accounts.test.ts`](../../src/core/api/compose/m6-runtime-accounts.test.ts)                    |
| U4 · major | A capable ACP installation used transfer after an idle process exited.                    | Use the negotiated load capability for the same installation and account. Transfer when the capability is absent or the identity changes.     | `5d743048` · R3945                    | B5, B8 · [`m6-acp-negotiation.test.ts`](../../src/core/api/compose/m6-acp-negotiation.test.ts)                      |
| U5 · major | Grouped options or null entries could hide the negotiated models and effort levels.       | Read model groups and effort selections. Skip boolean switches and tolerate optional values without inventing choices.                        | `5d743048`, `beb24904` · R3946        | B5, B14 · [`m6-acp-negotiation.test.ts`](../../src/core/api/compose/m6-acp-negotiation.test.ts)                     |
| U6 · major | A removed installation could remain signed in.                                            | Reconcile saved logins after a complete detection pass and discard stale probes. Keep account state on interrupted detection.                 | `77e005e6`, `afe38cae` · R3942        | B5, B13 · [`m6-runtime-accounts.test.ts`](../../src/core/api/compose/m6-runtime-accounts.test.ts)                   |
| U7 · major | A summary timeout could select a role that changed during transfer.                       | Verify the original role revision before committing the new session, including at the deadline.                                               | `adf793f0` · R3920                    | B6 · [`m6-handoff-role.test.ts`](../../src/core/api/compose/m6-handoff-role.test.ts)                                |
| U8 · minor | An older probe could restore a signed-out state after successful sign-in.                 | Start a fresh probe on successful exit and discard the late response from the previous generation.                                            | `77e005e6` · R3943                    | B5 · [`account-races.test.ts`](../../src/core/runtimes/install/account-races.test.ts)                               |

## Renderer state

| ID         | Failure before correction                                                              | Required behavior                                                                                                                                                                      | Revisions and decisions               | Cases                                                                                                         |
| ---------- | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| R1 · major | The sidebar omitted the policies that the selected runtime did not enforce.            | Carry the policy list through the conversation projection and show the warning only when the list is nonempty.                                                                         | `5379436e` · R4040                    | B25 · [`SidebarWarning.test.tsx`](../../src/renderer/src/features/sidebar/components/SidebarWarning.test.tsx) |
| R2 · major | Consent to a non-atomic merge survived a change of method.                             | Allow selection before consent. Require fresh consent after a method or head change, even when switching back.                                                                         | `58ee8f29` · R4041                    | B24 · [`ReviewUpdates.test.tsx`](../../src/renderer/src/features/code/pulls/ReviewUpdates.test.tsx)           |
| R3 · major | A successful retry kept the previous failure explanation.                              | Bind a live explanation to the current account and attempt. Discard stale results, including a second failure with identical jobs. Keep the original field comparison for older peers. | `ba567dd6`, `064f666f` · R4042, R4005 | B27 · [`PipelineDetail.test.tsx`](../../src/renderer/src/features/code/pipelines/PipelineDetail.test.tsx)     |
| R4 · major | A branch with an open pull on page two still offered creation.                         | Resolve both open and draft results before offering creation. Keep incomplete or failed reads distinct from confirmed absence.                                                         | `9427fea8` · R4043                    | B27 · [`WorktreePull.test.tsx`](../../src/renderer/src/features/code/changes/WorktreePull.test.tsx)           |
| R5 · major | A late read could show a runtime as enabled after settings had disabled it.            | Honor invalidations during in-flight runtime and session reads. Confirm that an older reply cannot replace newer state.                                                                | `5379436e` · R4044                    | B25 · [`RuntimeFeed.test.tsx`](../../src/renderer/src/features/providers/runtimes/RuntimeFeed.test.tsx)       |
| R6 · major | Chat showed zero changed files after a worktree read failed.                           | Distinguish loading, failure and unavailability from a confirmed empty checkout. Offer retry on a failed read.                                                                         | `2807869c` · R4045                    | B27 · [`SessionChanges.test.tsx`](../../src/renderer/src/features/chat/components/SessionChanges.test.tsx)    |
| R7 · minor | Reopening a resolved thread could hide its body and all reply controls.                | Reveal the body and actions when the thread reopens. Keep the collapse control on resolved threads.                                                                                    | `58ee8f29` · R4046                    | B24 · [`ReviewUpdates.test.tsx`](../../src/renderer/src/features/code/pulls/ReviewUpdates.test.tsx)           |
| R8 · minor | The automatic merge control still accepted another request after a definitive refusal. | Keep the control disabled with the localized reason for this pull after a confirmed refusal.                                                                                           | `58ee8f29` · R4047                    | B24 · [`ReviewUpdates.test.tsx`](../../src/renderer/src/features/code/pulls/ReviewUpdates.test.tsx)           |

The M5 comparison separates inherited defects from new paths. The underlying query cache already lost a conversation refresh during an outstanding read. M6 exposes that problem through the runtime list in R5. A thread whose resolved flag changes also stayed collapsed in the earlier component. In M6, remote review updates can deliver this transition. Both behaviors have regression tests. The earlier conversation schema did not carry the enforcement field used by R1.

R3 required a second correction. The original change reset the component on visible changes to the job, commit or start time. A retry could still produce the same visible snapshot. [ADR 0185](../adr/0185-pipeline-explanation-identity.md) records how the Core exposes an opaque attempt key to distinguish these snapshots. The original comparison still applies to older cached data.

## Reproduction record

The 28 runs below reached the failing assertions before the corresponding fixes. A marker only locates a case. Compare the assertion and its controls with the linked regression. Some runs include other targeted tests. Pass, failure and skip counts describe the entire command. Later additions to a shared fixture can produce a different number of tests on replay.

| Run | Affected reports               | Failed | Passed | Skipped | Log SHA-256 prefix |
| --- | ------------------------------ | ------ | ------ | ------- | ------------------ |
| B1  | P2, P3                         | 4      | 1      | 0       | `4ab40444f2f4`     |
| B2  | P1, P6                         | 6      | 0      | 0       | `f60cd57b25f6`     |
| B3  | P6                             | 1      | 4      | 0       | `cbca5e97ef8b`     |
| B4  | T1, T2, T3, T4, T5, T6, T7, T8 | 10     | 7      | 0       | `eea136f0d424`     |
| B5  | C4, C6, U1, U3, U4, U5, U6, U8 | 19     | 27     | 0       | `c180f198d6ac`     |
| B6  | U1, U2, U7                     | 9      | 7      | 7       | `6ea699949c2a`     |
| B7  | U3                             | 1      | 8      | 0       | `42d3b84a9f0c`     |
| B8  | U4                             | 1      | 13     | 0       | `37ac61932f63`     |
| B9  | U1                             | 3      | 8      | 0       | `820a731f42af`     |
| B10 | C2                             | 2      | 0      | 0       | `ac077d8ce9b6`     |
| B11 | U1                             | 2      | 3      | 0       | `22bb6dc42542`     |
| B12 | C2                             | 1      | 11     | 0       | `a696c809a4f3`     |
| B13 | U6                             | 1      | 2      | 0       | `78f1a57faf3a`     |
| B14 | U5                             | 2      | 13     | 0       | `72a6813a2c37`     |
| B15 | C1, C3, C5, P7                 | 3      | 0      | 0       | `a992996fb4c2`     |
| B16 | P4                             | 4      | 0      | 0       | `35c42b5075eb`     |
| B17 | P5                             | 2      | 0      | 0       | `6c8cac92b8ad`     |
| B18 | C3, P7                         | 2      | 0      | 0       | `0b55161ef002`     |
| B19 | P8                             | 3      | 0      | 0       | `522e8bc0ae04`     |
| B20 | F2, F3, F4, F5, F6, F7, F8     | 14     | 5      | 30      | `042d89fcac7b`     |
| B21 | F1                             | 2      | 0      | 0       | `b3ca1fc26942`     |
| B22 | F3                             | 1      | 0      | 5       | `4177b8adfcdc`     |
| B23 | F3                             | 1      | 0      | 0       | `51b69e431157`     |
| B24 | R2, R7, R8                     | 4      | 10     | 0       | `68afe2aa747e`     |
| B25 | R1, R5                         | 9      | 0      | 0       | `b06ee95810ae`     |
| B26 | C5                             | 2      | 1      | 0       | `5e50b261a9bf`     |
| B27 | R3, R4, R6                     | 10     | 2      | 0       | `a5fefb6931dd`     |
| B28 | F6                             | 2      | 4      | 0       | `9c0f9e05b74f`     |

## Focused checks after correction

These 13 selections cover the same reports on their individual implementation branches. The test totals include related cases. The location and contents of the reported assertion are checked separately from the test runner exit status.

| Run | Affected reports                   | Failed | Passed | Skipped | Log SHA-256 prefix |
| --- | ---------------------------------- | ------ | ------ | ------- | ------------------ |
| G1  | P2, P3                             | 0      | 129    | 0       | `4b3b3443f966`     |
| G2  | T1, T2, T3, T4, T5, T6, T7, T8     | 0      | 121    | 0       | `fc3b87844776`     |
| G3  | P1, P6                             | 0      | 60     | 0       | `a4f80b9ec477`     |
| G4  | C2                                 | 0      | 308    | 3       | `6602f8edd99f`     |
| G5  | U1, U2, U7                         | 0      | 364    | 3       | `c707e0d734e6`     |
| G6  | C2                                 | 0      | 134    | 0       | `439d7cd98cf2`     |
| G7  | C4, C6, U1, U3, U4, U5, U6, U8     | 0      | 249    | 3       | `b135fa171476`     |
| G8  | P8                                 | 0      | 51     | 0       | `003b63533661`     |
| G9  | P5                                 | 0      | 40     | 0       | `a91148887568`     |
| G10 | C1, C3, C5, P7                     | 0      | 40     | 0       | `e2ce6ee978c6`     |
| G11 | P4                                 | 0      | 45     | 0       | `4bdddd54d3cb`     |
| G12 | C5, F1, F2, F3, F4, F5, F6, F7, F8 | 0      | 251    | 1       | `0a5019366f58`     |
| G13 | R1, R2, R3, R4, R5, R6, R7, R8     | 0      | 314    | 0       | `220f02c1d140`     |

## Independent confirmation

The initial candidate did not pass review. Two blockers and 43 other distinct defects required correction. Of those 45, 43 were introduced with M6. R5 and R7 were also reproduced on the M5 baseline. C3 duplicates P7. The coordinator repeated the original failures on `8034eb3c` with **test-only changes** in seven clean processes. The controls account for 123 passes alongside 110 failures. These selections overlap the earlier commands. Do not add either set to the full-suite counts.

| Area     | Reports                        | Failed | Passed | Log SHA-256 prefix | Test patch SHA-256 prefix |
| -------- | ------------------------------ | ------ | ------ | ------------------ | ------------------------- |
| engine   | U1, U2, U7                     | 10     | 13     | `de6db4d65d88`     | `ca4a69cefda5`            |
| forge    | F1, F2, F3, F4, F5, F6, F7, F8 | 17     | 40     | `7f51443301b6`     | `a8d5b8af4d0e`            |
| git      | C2, P1, P2, P3, P6             | 14     | 16     | `780d2e0715f8`     | `6099e1a22863`            |
| login    | C4, C6, U1, U3, U4, U5, U6, U8 | 22     | 35     | `46c6f4a6ef15`     | `2ffe12c5d904`            |
| projects | C1, C3, C5, P4, P5, P7, P8     | 14     | 0      | `c3229a9de0cc`     | `6171734f7846`            |
| renderer | R1, R2, R3, R4, R5, R6, R7, R8 | 23     | 12     | `46289f8c3d60`     | `ec4d8fb9da91`            |
| terminal | T1, T2, T3, T4, T5, T6, T7, T8 | 10     | 7      | `5ed73b25edee`     | `6a79b153e84c`            |

Ten browser checks exercised the production views with controlled data. The final R3 and R4 runs supersede an earlier fixture with an invalid explanation ID prefix and event payload. The desktop check used the test build. These are local observations. Neither live provider behavior nor signed packaging was exercised.

The restricted macOS review process could not run all native cases. A separate pass on `6b810145` with `KODA_REQUIRE_SANDBOX=1` reproduced the 52 affected test titles and all 16 in a focused selection outside that process. The native selection passed 107 and skipped three. This is evidence for the later revision only. The earlier hosted [platform failure](https://github.com/ryan-mf-eloy/koda/actions/runs/50266983582) came from a test helper in the release bundle and required R4001.

## Checks beyond the original reports

These follow-ups are tracked separately from the six review totals.

| Change                    | Decision        | Verification                                                                                                                                                                                                                                                     |
| ------------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `1add6bf4`                | R4001           | Keep test factories in the test entry points. The hosted bundle test failed on all three operating systems before the fix.                                                                                                                                       |
| `6b810145`                | R4002           | Reconcile the session’s skill files after a missed native event. Preserve the fast coalesced notification path and check the fallback under an injected clock.                                                                                                   |
| `0d55f5ea` and `97683996` | R3948 and R3949 | Preserve Windows sign-in environment names and convert separators only after checking the permitted CLI root. Test the Windows branches locally and on the hosted runner.                                                                                        |
| `7257912b`                | R3923           | Honor CLI compaction support in new and cleared sessions before a run records the managing runtime.                                                                                                                                                              |
| `77dc1eea`                | R4003           | Keep the local exit test under L20 AC 18 and L22 §5.4. Its assertions are byte-identical to the earlier version.                                                                                                                                                 |
| `dcebadca` and `2c8a59cc` | R4004           | Two assertions failed before correcting the Copilot account probe. The targeted suite passed 115 and skipped two. A separate run of 17 tests verified a fresh injected value per attempt and no launch on generation failure.                                    |
| `f9b7a93c`                | R4007           | Interrupt port collection when the final owner leaves or the Core shuts down. The simulations cover a silent or late Windows helper, a delayed process cleanup and a macOS process listing that completes after shutdown. A second owner keeps collection alive. |
| `064f666f`                | R4005 and R4006 | Refresh the account and attempt identity for pipeline explanations. Exercise a workflow retry from the panel against the mock Core as well as the existing per-job path.                                                                                         |

At `5cfa2a5a` the [Windows job](https://github.com/ryan-mf-eloy/koda/actions/runs/50285702195/job/155102970918) had one failure, 8,555 passing tests and 197 skips. The ACP login fixture timed out draining the Core and directory removal then reported a busy handle. The other three jobs passed. The sandbox step ran on Linux and macOS. The hosted log does not identify the process holding the directory. The test below reproduces one concrete mechanism on a simulated Windows helper using the same Core composition.

| Decision        | Run                             | Results                               | Log SHA-256 prefix |
| --------------- | ------------------------------- | ------------------------------------- | ------------------ |
| R4007           | Before repair, targeted tests   | 7 failed, 12 passed                   | `7c50bc1167c8`     |
| R4007           | After repair, targeted tests    | 141 passed, 1 skipped                 | `28003ce1541b`     |
| R4007           | After repair, three repetitions | Each run passed 8 and filtered out 11 | `df5669bcc4e5`     |
| R4005 and R4006 | Before repair, targeted tests   | 9 failed, 41 passed, 5 skipped        | `0c3e55da98f5`     |
| R4005 and R4006 | Before repair, browser          | 1 failed                              | `1a945c720eb3`     |
| R4005 and R4006 | After repair, targeted tests    | 50 passed, 5 skipped                  | `f5b707a53112`     |
| R4005 and R4006 | After repair, browser           | 1 passed                              | `d76e6ca8edb6`     |

The R4007 selection on macOS skips the Linux socket lookup. The R4005 and R4006 selection uses the mock contract command, which skips the five headless Core cases in that file. The [full comparison](m6-contract-evidence.md) uses a separate test build.
