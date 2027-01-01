# M5 adversarial review, round 1

This reconstruction compares `58c369ef` with `72c0a665`. Five reports survive
alongside the test sources and the decisions. The original issue list and severity
labels were unavailable. The table groups 37 observable effects, provisionally
classified as 11 blockers, 24 major and two minor issues. These are retrospective
categories. The original counts remain unknown. The six retained screen IDs
are the only numbers we can attribute to individual historical findings.
The independent replay below checks the fixes within this same round.
The [five correction reports](m5-reports/) retain the earlier grouped results.

## What can be counted

| Observation                                       | Evidence and limit                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 32 decisions                                      | `docs/spec/logic/RECONCILIATION.md:837–868`. The range is sparse. `git diff 58c369ef 72c0a665 -- docs/spec/logic/RECONCILIATION.md` adds exactly these 32 rows.                                                                                                                                                                                                                                          |
| 26 decisions have matching isolated case material | R2150–51, R2160–64, R2170–73, R2180–87, R2190–94, R2200–01. Several decisions cover multiple effects. One effect sometimes crosses two decisions.                                                                                                                                                                                                                                                        |
| 6 other decisions                                 | R2169 is expressly described as a follow-up. R2188 extends the R2184 tests. R2210–13 have no separate pre-fix reproducer among the isolated files. See the new controls below. The Git history alone does not assign these to the original review.                                                                                                                                                       |
| 5 reports cover 19 decisions directly             | 18 in the first group plus R2169. The 13 rows outside direct report coverage are R2180–88 and R2210–13. The revocation report mentions R2187 as a prerequisite. Its original account run already contained that storage fix.                                                                                                                                                                             |
| 6 original finding IDs survive                    | The untracked `e2e/electron/review-screen.electron.ts:63,74,94,124,140,195` in the review checkout names F34, F36, F35, F33, F37 and F9. The cases select the observed or corrected expectation using `REVIEW_SIDE`. The scripts are not test output. F37 does not establish either the number of findings or a continuous sequence.                                                                     |
| 43 isolated files                                 | 36 `review-findings-*` test files, 1 screen suite and 6 helpers or fixtures. 35 of the 36 test files have the same relative path without the prefix in the integrated change. The other one, `m5-package-view`, shares assertions with `m5-installer-environment`. `platform` factors out the sandbox harness. Copied pre-existing tests, controls, data rows and fixtures do not count as new findings. |
| 41 changed test files                             | `git diff --name-only 58c369ef 72c0a665` restricted to `*.test.ts`, `*.test.tsx` and `*.electron.ts` yields those 35 plus `m5-knowledge-forge`, `m1-schema`, `m5-schema`, `packages`, `agent-extras` and `eslint-rules`. These include test infrastructure and coverage extensions.                                                                                                                      |
| 26 commits after 58c369ef                         | 19 non-merges and 7 merges. The first-parent integration commits are `47fe9697`, `a278e935`, `9815515a`, `6e0dc0b2`, `65b30167`, `03e84b28` and `72c0a665`. R2213 is introduced by the final merge itself.                                                                                                                                                                                               |
| Recorded severity                                 | No finding-level BLOCKER, MAJOR or MINOR assignments survive in the checked sources. The M5 plan identifies milestone risk without assigning a severity to individual cases. The historic counts by severity and exact number of original findings remain unknown.                                                                                                                                       |

At the time of recovery both original checkouts had HEAD `3a4da74e`. The **review index** differs from `39e2de7b` only in 12 documents and `test/fixtures/mcp-launch/s8-app.mjs`, with no difference under `src`. It differs from `58c369ef` only in three documents and `src/core/api/compose/m4-connector-selection.test.ts`. The latter two revisions also have identical production sources. The **base checkout** is clean at M4 and has no isolated R1 cases. The review index, plus the untracked case files, supplies the pre-fix material. Its HEAD alone is the wrong comparison. The revocation report names a later, partially fixed starting point, `49c3ec34`.

The 37 lines of effect descriptions below are an editorial grouping. For example, dividing the initialization and draft cases into two lines or combining both R2184 effects changes that count while preserving exactly the same evidence. Matching the highest visible ID does not recover the original ledger.

## Evidence key

Test anchors below use the original untracked `review-findings-` filename in the review checkout on the left, followed by the integrated filename without that prefix at `72c0a665` on the right. A single name and `x → y` give original and integrated line numbers at that boundary. Test names omit `.test.ts`, or `.test.tsx` for React components. Screen IDs refer to the six Electron cases above.

| Prefix | Directory                                               |
| ------ | ------------------------------------------------------- |
| C      | `src/core/api/compose`                                  |
| L      | `src/core/mcp/launch`                                   |
| A      | `src/core/integrations/accounts`                        |
| O      | `src/core/mcp/oauth`                                    |
| M      | `src/renderer/src/features/integrations/components/mcp` |
| Mock   | `src/renderer/src/services/mock-core`                   |

A named run below is reported at group level. **Source** means the fixture and correction survive, with no directly matching run outcome in the five reports. Only the labels in the **Estimate** column are retrospective judgment. BLOCKER flags a possible authority, confidentiality or revocation violation. MAJOR flags incorrect operation, persistence or consent information. MINOR flags display-only effects with no demonstrated change to effective access. These estimates describe the historical effect, carry no original reviewer attribution and should stay out of historical severity totals.

## Recovered cases

### Supervision

`docs/plan/m5-reports/r1-supervise.md:13–27` names `m5-r1-sup-red1`, `-red2` and `-red4` against `39e2de7b`. It records two intermediate timing failures and a final `-green3` run of 143 passing tests in 30 files with three skips on macOS. The Windows batch and two optional benchmarks were skipped.

| Decision | Historical effect                                                            | Original case → current regression                                              | Correction                                                                               | Estimate |
| -------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | -------- |
| R2150    | Stop or shutdown could return before cleanup and allow overlapping children. | red1, L/lifetime:8 → 10, explicit and idle modes with stopAll                   | `63ee87ba` serializes pending drains in L/lifecycle.ts.                                  | MAJOR    |
| R2150    | A lost SDK connection could leave a live status until child exit.            | red2, C/m5-transport-loss:11 → 11. L/lifetime:96 adds the same-turn retry case. | `63ee87ba` preserves the SDK callback in L/session.ts:77 and joins cleanup before retry. | MAJOR    |
| R2150    | OS spawn failures bypassed bounded retry.                                    | red1, L/lifetime:40 → 45. Line 82 checks the policy refusal control.            | `63ee87ba` classifies spawn failures separately and limits retries.                      | MAJOR    |
| R2151    | Runtime removal could leave an initializing child or a managed draft active. | red1 and red4, L/managed-lifetime:79,113 → 125,170                              | `63ee87ba` drains only acquired leases of that runtime in L/runtime-consumers.ts:24.     | MAJOR    |
| R2151    | A temporary write failure permanently excluded a verified digest.            | red1, L/managed-lifetime:14 → 15                                                | `63ee87ba` persists only verifier failures in L/runtime.ts:127.                          | MAJOR    |

### Tool authority and dispatch

`docs/plan/m5-reports/r1-tools.md:15–31` reports five original failure assertions in `m5-r1-tool-red2`, a two-account reproduction in `-red5`, and 347 passes in `-green2` with the Linux orphan test skipped on macOS. It describes the final scope without a final pass count. The separate native-label case is below.

| Decision | Historical effect                                                              | Original case → current regression                                                                                                      | Correction                                                                                                   | Estimate |
| -------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | -------- |
| R2160    | A returning standalone tool could lose a disable or raised risk class.         | red2, C/m5-tools-refresh:48 → 48, removed and changed variants                                                                          | `a07b95bb` retains signed restrictions at withdrawal in `src/core/mcp/tools/review.ts:216`.                  | BLOCKER  |
| R2161    | Retry could reach a different account or proceed without the original binding. | red2 and red5, C/m5-tools-retry:47 → 48 and C/m5-tools-native-retry:88 → 93, changed default                                            | `b7f0f752` checks the bound step and destination in `src/core/tools/pipeline/pipeline.ts:339`.               | BLOCKER  |
| R2162    | A fresh one-shot approval failed to reach the same target once.                | red2 and red5, C/m5-tools-retry:61 → 61 and C/m5-tools-native-retry:88 → 93, unchanged default. Line 68 of the former adds live denial. | `b7f0f752` carries the consumed grant through dispatch while preserving denials.                             | MAJOR    |
| R2163    | Decoded prompt content could evade the check before RPC delivery.              | red2, C/m5-tools-refresh:74 → 73, resource, image and audio                                                                             | `a07b95bb` checks decoded binary fields in `src/core/mcp/tools/content.ts:168`.                              | BLOCKER  |
| R2164    | Dispatch counted its own reservation twice at the last available reply.        | red2, C/m5-tools-reservation:79 → 79, 9 and 59 prior reservations                                                                       | `b7f0f752` excludes the current reservation only at dispatch in C/m5-reply.ts:195 and the guardrail service. | MAJOR    |

### OAuth recovery

`docs/plan/m5-reports/r1-oauth.md:8–33` expressly identifies **four** findings. Eight failing assertions in `m5-r1-oa-red2` plus the overdue refresh reproduction in `-resume-red1` do not imply nine findings. The first preview fixture error and passing replacement control are excluded. The report records 139 passes across 24 files in `-final`.

| Decision | Historical effect                                                                                 | Original case → current regression                                                                 | Correction                                                                                                                | Estimate |
| -------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | -------- |
| R2170    | Reuse of a confidential registration did not properly distinguish matching and conflicting forms. | red2, A/confidential:6 → 6                                                                         | `62c1dc34` compares the submitted form and retires its duplicate in O/client-secret.ts:17 and O/clients.ts:197.           | MAJOR    |
| R2171    | Reindex or registration cleanup could report failure or cancellation after adoption committed.    | red2, A/adoption-finality:6,27,37 → 6,39,49                                                        | `8fcf05bc` publishes completion before later work in A/adoption.ts:205.                                                   | MAJOR    |
| R2172    | A delayed refresh successor could survive account removal.                                        | red2, O/late-rotation:4 → 4. Line 35 is the superseded sign-in control.                            | `62c1dc34` retains the client through successor revocation. `72c0a665` later adds outcome handling in O/grants.ts:72,177. | BLOCKER  |
| R2173    | Idle expiry and missed refreshes after a locked restart could interrupt access.                   | red2 and resume-red1, C/m5-idle-oauth:5 → 5 and A/idle-oauth:6 → 25. Line 52 adds short lifetimes. | `8fcf05bc` schedules the shared refresh path and resumes overdue work in A/schedule.ts.                                   | MAJOR    |

### Launch, consent, forms and wipe transport

The original evidence in this section consists of source files. No R1 run report for this slice survives here. The five screen IDs F33–F37 and F9 identify individual observed behaviors. The pre-fix editor and mock tests do not include the later zero/unknown and Docker controls.

| Decision | Historical effect                                                                             | Original case → current regression                                                                                                                                        | Correction                                                                                                                                                                        | Estimate |
| -------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| R2180    | npm and PyPI installer home handling conflicted with production environment policy.           | C/m5-installer-environment:36 → 36,46–59                                                                                                                                  | `c98094d2` supplies a package-local home and Windows-only profile in L/packages.ts:131.                                                                                           | MAJOR    |
| R2180    | A Windows shim displaced private argument positions.                                          | L/import-shim:9 → 9, with and without secret import                                                                                                                       | `c98094d2` shifts the private indices past the inserted script in L/prepare.ts:153.                                                                                               | BLOCKER  |
| R2181    | A confined wheel could not use its linked managed interpreter.                                | L/python-sandbox:9 → 9. L/platform:10 → 10 supplies the shared fixture control.                                                                                           | `56cf7fa7` grants read access only to the resolved installation in L/endpoint.ts:107,157.                                                                                         | MAJOR    |
| R2182    | F34 showed Replace for an absent private value.                                               | C/m5-s8-client:233 → 233 and `src/renderer/src/features/integrations/lib/mcp.test.ts`:49 → 49                                                                             | `af31367a` distinguishes dropped fields from stored values in L/views.ts and renderer draft helpers.                                                                              | MAJOR    |
| R2182    | F35 failed to replace one transport with the other.                                           | C/m5-server-edit:17 → 17 and Mock/connections/lifecycle:85 → 85                                                                                                           | `af31367a` resets incompatible fields and requires fresh review through `src/contracts/mcp-settings.ts`.                                                                          | MAJOR    |
| R2182    | F36 retained the prior working directory after clearing it.                                   | C/m5-server-edit:44 → 44, M/McpEditor:167 → 167 and Mock/connections/lifecycle:85 → 85                                                                                    | `af31367a` sends and handles an explicit null reset, preserving omitted updates.                                                                                                  | MAJOR    |
| R2183    | F33 offered preview without the necessary OAuth sign-in.                                      | M/McpReview:131 → 131 and M/McpAuth:85 → 85, including replayed completion                                                                                                | `af31367a` exposes OAuth before preview and refreshes once after completion in M/McpReview.tsx and M/McpAuth.tsx.                                                                 | MAJOR    |
| R2183    | F37 counted disabled tools in the inventory summary.                                          | C/m5-server-edit:57 → 57 and Mock/connections/lifecycle:105 → 105                                                                                                         | `af31367a` filters approved, enabled, matching definitions in L/views.ts:73,98 and mock projections, retaining all review entries.                                                | MINOR    |
| R2184    | Two executables in one package could look the same. The verified dependency count was absent. | C/m5-package-view:36,63–72 and C/m5-installer-environment:36,63–72 → C/m5-installer-environment:36,67–83. Mock/connections/lifecycle:126 → 126 and M/McpEditor:187 → 187. | `c10316ab` presents the launcher and bin, stores and hashes the dependency count in L/identity.ts:38 and L/views.ts:50. Also see ADR 0119.                                        | MAJOR    |
| R2184    | Approved authorization origins were missing from the next consent review.                     | L/endpoint:149 → 149 and M/McpEditor:187 → 187                                                                                                                            | `c10316ab` projects existing origins in L/views.ts:51 and the consent component.                                                                                                  | MAJOR    |
| R2185    | A paired caller with chat scope could accept a local URL request.                             | C/m5-elicitation-client:231 → 234, with and without chat scope                                                                                                            | `bbd7d9e6` limits URL acceptance to the local desktop in `src/core/mcp/frames/elicitation.ts:196`.                                                                                | BLOCKER  |
| R2185    | F9 left an optional empty multi-select in a submitted answer.                                 | `src/renderer/src/features/chat/components/blocks/form/FormBlock.test.tsx`:289 → 289                                                                                      | `bbd7d9e6` omits empty optional groups in FormBlock.tsx.                                                                                                                          | MAJOR    |
| R2186    | One keyboard activation could authorize repeated App gestures.                                | `src/main/frame-csp.test.ts`:103–113 → 103–113 and `e2e/electron/mcp-app.electron.ts`:195–204 → 195–204                                                                   | `bbd7d9e6` coalesces repeat and the associated click in `src/contracts/security/frame-csp.ts:65–76`.                                                                              | BLOCKER  |
| R2187    | A failed integration wipe lost the public revocation details at the storage boundary.         | `src/contracts/entities/storage.test.ts`:185 → 185 and `src/core/storage/wipe.test.ts`:179–186 → 179–186                                                                  | `49c3ec34` preserves bounded public instructions in the result and event via `src/contracts/entities/storage.ts:216` and ADR 0120. R2201 separately supplies the vendor guidance. | MAJOR    |

### Ownership and account state

`docs/plan/m5-reports/r1-ownership.md:19–34` records five account assertions in `m5-r1-data-red1` and five agent cases in `-red3` against `39e2de7b`. The malformed ID in `-red2` was corrected. The report records overlapping runs of 166 and 110 passes, each with one skip. It describes the final combined check without publishing its result.

| Decision | Historical effect                                                            | Original case → current regression                                                         | Correction                                                                                      | Estimate |
| -------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- | -------- |
| R2190    | Owned servers and credentials could outlive deletion or restart.             | red3, C/m5-ownership-agent:32 → 52. Line 129 adds cleanup failure and retry.               | `8e8ade5f` joins recoverable removal through L/removal.ts:29 and the agent lifecycle, ADR 0130. | BLOCKER  |
| R2190    | A missing or deleting owner could be bound or authorize an in-flight launch. | red3, C/m5-ownership-agent:52,63 → 89,109. Line 149 adds the delayed scope-change control. | `8e8ade5f` rechecks ownership at binding, launch and commit.                                    | BLOCKER  |
| R2191    | A detached identity could be probed after credential removal.                | red1, C/m5-ownership-health:45 → 72                                                        | `5805d1fb` keeps the account expired in A/health.ts:85.                                         | MAJOR    |
| R2192    | An automatic identity check could clear a repository-specific SSO denial.    | red1, C/m5-ownership-health:56 → 88                                                        | `5805d1fb` preserves SSO state for system probes in A/health.ts:76.                             | MAJOR    |
| R2193    | A Notion REST traversal could continue during disconnect.                    | red1, C/m5-ownership-health:81 → 129                                                       | `5805d1fb` ties requests to the account lifetime in C/m5-knowledge-rest.ts:118.                 | BLOCKER  |
| R2194    | Native GitHub and GitLab avatars did not reach the approved blob path.       | red1 group, C/m5-ownership-health:65 → 109. Malformed avatar control at 75 → 123.          | `5805d1fb` passes optional metadata through `src/core/integrations/native/identity.ts:82,103`.  | MINOR    |

### Vendor revocation and manual guidance

`docs/plan/m5-reports/r1-revocation.md:29–49` records 14 failures and one passing control against **49c3ec34** in `m5-r1-rev-red4`. The first 15 regressions passed in `-green1`. The next run timed out before tests. Linux passed 203 tests across 28 files and the separate type, lint and locale checks followed. These are fixture results. No vendor account was tested.

| Decision | Historical effect                                                                               | Original case → current regression                                                                                                           | Correction                                                                                            | Estimate |
| -------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | -------- |
| R2200    | Slack token and BYO disconnect or wipe missed vendor revocation.                                | red4, `src/core/provider-net/connections/slack-revocation.test.ts`:35,50,64 → 54,87,102, including unconfirmed responses and legacy bindings | `a39ddcbd` binds the reviewed destination at adoption and checks the Slack result via O/slack.ts.     | BLOCKER  |
| R2201    | An unconfirmed OAuth removal lacked a surviving, vendor-only notice.                            | red4, C/m5-revocation:7 → 14, rejected and accepted outcomes                                                                                 | `a39ddcbd` forwards the revocation result through A/remove.ts:158–175 and C/m5-account-notices.ts.    | MAJOR    |
| R2201    | Manual GitHub device and PAT revocation lacked vendor instructions, including after fresh boot. | red4, A/manual-revocation:5 → 6 and C/m5-revocation:28 → 44. A/manual-revocation:56 adds an orphaned-vendor control.                         | `a39ddcbd` supplies public guidance through A/remove.ts:91,190–199. R2187 carries it across the wipe. | MAJOR    |

## Other changes and coverage limits

| Decision | Available evidence                                                                                                                                                                                                                                            | Limitation                                                                                                                                                                                          |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R2169    | `r1-tools.md:22–27` names `m5-r1-tool-label-red`. `65a3d6e8` changes native validation in `src/core/integrations/native/identity.ts:8`. C/m5-tools-native-retry:142 tests a valid Unicode GitHub title, invalid controls and exact delivery. Estimated MAJOR. | The title-specific test was a follow-up. The report omits its final result. It passed in the nine-case comparison below.                                                                            |
| R2188    | `f3081e8d` expands M/McpEditor:187 and Mock/connections/lifecycle:126 to cover unknown versus zero and Docker's short display plus full digest.                                                                                                               | Test and spec extension of R2184. No independent production change or separate pre-fix failure.                                                                                                     |
| R2210    | `43dfaf5b` changes the mock grant projection in Mock/connections/grants.ts:41. Mock/handlers/agent-extras:151,193 covers create, copy, update, delete and bridge exclusion. Estimated MAJOR.                                                                  | The original contract job failed the cross-transport comparison. See the hosted evidence below. The tests target the mock. They do not by themselves establish parity on a real desktop.            |
| R2211    | `e4357b11` changes C/m5-elicitation-client:132–136,205 to wait for the exact peer receipt after cancellation or expiry.                                                                                                                                       | This test predates the change. The isolated copy already contains it at 201–202. The later edit changes observation ordering only. The hosted Windows failure and a controlled replay appear below. |
| R2212    | `622784e8` updates `src/core/provider-net/credential-channel.ts:10–15`. C/m5-knowledge-forge:43,96–100 checks authorized HTTPS and refusal of HTTP. Estimated MAJOR.                                                                                          | The prior case is absent from the isolated copies. The controlled Linux runs below used an image with socat and no nc.                                                                              |
| R2213    | Merge `72c0a665` introduces C/m5-revocation:125 and the combined confirmation check in O/grants.ts:177–191, ADR 0131. Estimated MAJOR.                                                                                                                        | R2172 checks cleanup. R2201 checks notification. This particular simultaneous disconnect and blocked refresh is absent from the saved pre-fix case and from the earlier revocation report.          |

## Independent replay on December 17

The comparison used Node 24.21.0, pnpm 10.28.0 and macOS arm64, eight workers
at most and one foreground suite at a time. Both revisions had the same 35
recovered Vitest files. The local providers, authorization servers, launchers
and editor scenarios used disposable data. The results do not certify a live
vendor connection.

| Suite                                       | Before                          | After                           | Interpretation                                                                                                 |
| ------------------------------------------- | ------------------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| 160 original node and web cases             | 78 failed, 81 passed, 1 skipped | 4 failed, 155 passed, 1 skipped | 34 failing files became three. All four remaining failures also occurred before the changes.                   |
| Nine maintained cases for those three files | 9 failed                        | 9 passed                        | The same maintained assertions ran at both revisions.                                                          |
| Two recovered Electron app cases            | 1 failed, 1 passed              | 2 passed                        | Without a fresh gesture the frame now receives `mcp.app_gesture_required`. The translated notice is a control. |

The original adoption test polls for the live callback during a local OAuth
exchange. The maintained case waits for the adoption callback, then cancels
during registration cleanup and checks both completion and the absence of
revocation. The original managed Node draft fixture returns the same consumable
HTTP response twice. The maintained case returns a new response for each request.
Both GitHub retry cases originally used pull request creation without message
permission. The maintained cases use a permitted merge requiring approval, keep
two explicit accounts and check the resulting destination and write count.
A separate case exercises valid and invalid titles for pull request creation.

To repeat the nine-case comparison, use clean checkouts of both revisions. Copy
the three test files from `72c0a665` to new names ending in `.test.ts` beside
their original paths at `58c369ef`. Run those copies with the node project.
The maintained command on the corrected side is

```sh
CI=1 pnpm exec vitest run --project node \
  src/core/integrations/accounts/adoption-finality.test.ts \
  src/core/api/compose/m5-tools-native-retry.test.ts \
  src/core/mcp/launch/managed-lifetime.test.ts
```

The untracked historical sources were available for the paired comparison.
A clean clone contains the maintained regressions listed above. The original
test totals, correction reports and subsequent repetitions overlap and must
never be added together.

## Hosted evidence at the original boundary

The [Windows log](https://github.com/ryan-mf-eloy/koda/actions/runs/49955225049/job/153976648519)
at `58c369ef` shows exactly one failed test. The expiry case read
`booking.trace` at line 133 before it existed. This is the same failure
observed under a controlled delay below (R2211). The [contract job](https://github.com/ryan-mf-eloy/koda/actions/runs/49955225049/job/153976647998)
failed two assertions about the shared change topics at lines 353 and 374
of `m1-shapes.contract.ts`. Only the real leg reported the integration
change. The grant parity work in `43dfaf5b` exercises that difference on
both sides (R2210). The subsequent [integrated run](https://github.com/ryan-mf-eloy/koda/actions/runs/49979387620)
passed all four required jobs at `65b30167`.

## Desktop and supplemental controls

The six recovered screen scenarios check the actual desktop with disposable
profiles and local providers. The observed expectations at `58c369ef` matched
all six original behaviors. Running the corrected expectations instead failed
six of six at that revision. They passed five of six at `72c0a665`. F36 still
displayed a conflict on immediate reopen after a successful reset. The Core
already held the default directory. Reading storage alone missed the defect.

The [maintained Electron case](../../e2e/electron/mcp-management.electron.ts)
reproduced F36 again at `16a3882c`. An old detail returned while the cache was
refreshing, so the editor pinned the previous hash. Separate failing tests
showed that the mock and desktop accepted a stale update. A simulated
175 ms detail delay also reproduced a late read overwriting a second window's
change. R2257 waits for a current detail, drops superseded reads, preserves
edits on a status refresh and compares the submitted hash under the server
lock. Callers that omit the precondition keep the original contract.
The [composed regression](../../src/core/api/compose/m5-server-edit.test.ts)
checks both the refusal and a permitted edit. The [contract case](../../test/contract/m5-servers.ts)
checks both transports.

All six corrected desktop expectations passed at `53554146`. F34 allows the
missing private argument to be entered. F35 switches from stdio to HTTP, F36
restores the default directory and F33 offers sign-in before preview. F37
counts only the one enabled definition out of two. F9 submits the answer
without an optional selection. The different expectations on the original
side are evidence of the earlier behavior and give no credit for the fix.

| Decision | Reproduction                                                                                                                                                                                        | Result                                                                                                                                                                                                              |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R2188    | Additional unknown, zero, digest and selector assertions on top of R2184.                                                                                                                           | These extend the controls. They are not a second production defect.                                                                                                                                                 |
| R2210    | Run the two maintained mock agent grant cases at `58c369ef` and `72c0a665`.                                                                                                                         | Both failed before and passed after the change. The desktop uses the separate composed ownership tests.                                                                                                             |
| R2211    | Apply the two assertion versions from the parent of `e4357b11` and that commit to the same `72c0a665` Core. Delay the fixture trace write by 175 ms after the SDK response and run the expiry case. | The immediate read failed with `ENOENT`. Waiting for the exact receipt passed within the original deadline. The delay was simulated.                                                                                |
| R2212    | Repeat the composed private repository case at `e4357b11` and `622784e8` in a Linux arm64 container with socat, without nc and without external networking.                                         | The first failed at the repository assertion. The second passed. Both used local test endpoints.                                                                                                                    |
| R2213    | At `03e84b28` disconnect while the fixture refresh is blocked, then return the replacement pair. Repeat with the same test at `72c0a665`.                                                           | The earlier revision attempted four revocations but provided zero notices instead of one. The corrected run passed. The older `58c369ef` comparison stopped before that assertion and cannot establish this effect. |

R2210–13 are kept separate from the retrospective counts because the original
assignment is unknown. These controls do not constitute another review round.
