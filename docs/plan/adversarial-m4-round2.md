# M4 adversarial review, round 2

Seven independent reviewers traced the first corrections through their callers, durable
state and visible behavior. Each read a fixed commit or integration tree. The identifiers
below refer to those views. The [decisions](../spec/logic/RECONCILIATION.md) and the
committed regression cases preserve the findings when a temporary tree expires.

| Slice                           | Blocker | Major | Minor | Total |
| ------------------------------- | ------: | ----: | ----: | ----: |
| Context and provider search     |       2 |     2 |     0 |     4 |
| Memory and skills               |       0 |     3 |     1 |     4 |
| Storage and agent transfers     |       0 |     2 |     1 |     3 |
| Attachments and local artifacts |       0 |     2 |     1 |     3 |
| Frames                          |       0 |     1 |     1 |     2 |
| Knowledge                       |       0 |     4 |     0 |     4 |
| Renderer and transport parity   |       0 |     2 |     0 |     2 |
| Total                           |       2 |    16 |     4 |    22 |

The checks below have overlapping scopes. Their totals cannot be added together.
Timing, CI fixture and integration changes discovered while applying them are recorded
separately in the specification.

## Context and provider search

The review compared the seven first-round fixes with the composed paths at `09334f98`. The budgeting, approval cancellation, attachment projection, skill restoration and usage refresh paths were present. Two authorization gaps remained in replay and two failures affected summary continuity.

1. **Blocker, R525.** Receipt replay combined the session, agent, provider call ID and model. A different model in the same session can reuse that provider ID. In `context/assembly/history.ts`, `tools/pipeline/native-search.ts` and `provider-net/native-search.ts`, preserve the exact originating step. Give two models distinct markers under the same provider ID and require B's next request to contain only B's marker.
2. **Blocker, R526.** A page read through `read_tool_output` lost its search provenance. Reading the same material by blob or paging a page could expose evidence after switching models. Preserve the original restriction through every page, including replay and summary. Same-model paging must keep working.
3. **Major, R527.** In `context/compaction/execute.ts` a valid summary could force a shorter tail. The committed boundary then covered turns omitted from the actual request. Fill the fixed prefix, place a fact in the oldest tail turn and force a shorter suffix. The accepted summary must be computed from the full extended range.
4. **Major, R528.** The second attempt reserved 8,000 tokens for reduction even in an 8,192-token window. A malformed response caused fallback after just one request. Check that a fitting transcript receives its second request and that a larger range can still be split within the input and output allowances.

### Corrections in context

- R525 (`f903d710`) reproduced both origin markers in B's later HTTP body. R526
  (`7756cefc`) reproduced the leaked page in a request and summary and allowed a
  read by a different model after restart. Receipt replay and every subsequent page
  follow the originating local step. Repeated page reads by the same model work.
  Of the focused cases, 196 passed and one was skipped. When a blob hash has multiple
  identical owners in one session, the oldest inserted owner supplies the restriction.
- R527 and R528 (`08ced148`) reproduced a missing displaced turn and a one-attempt
  fallback at 8,192 tokens. The retry now respects the actual input and output limits.
  A changed summary boundary must include the additional source text. The corrected
  focused run passed 41 tests and the selected S7 scenario.

## Memory and skills

The review of tree `148d6bbbf0` followed standalone library edits, agent import, note history and maintenance across restarts. The prior proposal, review, deduplication and stale-card fixes had dedicated checks.

1. **Major, R519.** Changing a library opt-out could leave the editable agent revision unchanged. A stale editor could silently revert the new decision. Cover toggles, local copies, rename and deletion through the effective list, slash tools and the next request.
2. **Major, R520.** Importing an agent into a library that lacks one of its disabled skills could fail in the Core or restore a name with no local match in the simulator. Warn about the missing name, preserve matching choices, check every reviewed identity again before publication and reject stale reviews atomically.
3. **Major, R521.** Computing revision IDs from retained rows could reuse a pruned revision number. An old restore selector could then resolve to unrelated content. Exercise expiry, import, reboot and restoration on a current and an older profile.
4. **Minor, R522.** Restarting the app every day could indefinitely postpone the weekly index check. Corrupt one term in the disposable external-content index, advance a week in daily increments and recover the missing match. Preserve live inference work and retry a failed repair.

### Corrections in memory and skills

- R519 (`51ca2d4f`) first failed in three Core and two mock cases. An independent
  change to a disabled name advances the affected agent's revision and feed. The
  focused run passed 101 Node and 15 Web cases.
- R520 (`fc2c19f1`) reproduced the incompatible import and inconsistent selection.
  Both transports preserve available names, warn about omitted names and check the
  reviewed library again on commit. The focused run passed 31 tests.
- R521 (`c039ec10`) reproduced revision reuse after pruning with new and legacy
  data and with the simulator. A durable increasing counter keeps old selectors
  invalid. The focused run passed 32 Node and 14 Web cases.
- R522 (`d7a752d5`) failed two recovery checks including an asynchronous open with
  eight daily boots. The due date now follows the last successful maintenance.
  The focused run passed 121 Node and 51 Web cases.

## Storage and agent transfers

Static review of `315a2251` with the output registration changes in `893e8a24` covered the five previous findings. The new importer streams the history and validates resolved models before publication. Vector recount without the extension counts retained slots. Restart now hides unconfirmed projections. The clear sequence survives recreation of the old preferences origin. Three remaining interactions needed regression tests.

1. **Major, R512.** Import could bind identical knowledge blobs twice and admit a transaction beyond the new agent’s allowance. Compare `agents/transfer-commit.ts` and `knowledge/admission.ts` with `knowledge/create.ts` and the distinct-blob sum in `storage/storage-recount.ts`. Attempt the duplicate and an over-limit commit separately. Replace an item while its predecessor is deleting and compare the incremental and full counts. The three initial checks admitted both invalid commits and measured 38 bytes where one copy occupied 19. The fix in `384b1f6b` passed 83 focused checks and preserved retry or discard after refusal.
2. **Major, R513.** A recovered eviction can run before a new output measurement. Check the boot order in `storage/create.ts`, the dispatch in `storage/accounting.ts` and the stored trim threshold in `storage/agent-cache.ts`. Restart with a smaller effective root and a queued automatic eviction. The cache must survive when it fits.
3. **Minor, R514.** Replay verifies each conversation while reading its own descriptor. Changing an earlier file while inserting a later one could escape the review-wide invalidation in L10 §5.9. Keep the atomic rollback test from R500 and mutate an already replayed conversation from the second callback. Reject the changed review before publication.

The third item concerns changes to the reviewed tree. The bytes already consumed by the importer had passed their own checks.

### Corrections in storage

- R512 (`384b1f6b`) reproduced a committed duplicate and a one-byte overage.
  The import checks the same identities as admission and accounts for deferred
  reclamation. The focused run passed 83 cases.
- R513 (`2e71e1a2`) reproduced the race after draining the older recount.
  Recovered automatic eviction obtains fresh usage and checks reservations again.
  The focused run passed 42 cases.
- R514 (`69f367f7`) reproduced a change to the first file while replaying the
  second. Recheck all reviewed identities before publishing either conversation.
  The focused run passed 71 cases, including rollback, discard and a fresh import.

## Attachments and local artifacts

Read-only review of `b7291450d0` with the media and watcher fixes, including the voice changes in `016f271e`. The six previous findings had identifiable implementation paths.

1. **Major, R535.** `tools/files/output.ts` and the scanner sent native overwrites through external version coalescing. Externally revise B, rescan and move A over B within a minute. B must retain both prior snapshots, its identity and the new version. Later external edits must not replace the native write.
2. **Major, R536.** Discovery during the move attributed unrelated external files to the same run. Create a file before watch delivery, perform a tainted move and verify attribution and taint only on the true destination or moved subtree.
3. **Minor, R537.** A denied inspection during a degraded watch retry could cancel the next timer. Preserve denial and all existing rows. Restore permissions and require automatic recovery without listing the folder.

### Corrections in local artifacts

Five cases failed in the first composed run. The follow-up covered overwrites
with identical bytes and a denied inspection at startup. Moving a file and a
directory both attributed three paths to a run that had changed just one.

- R535 (`b8d02952`) keeps the destination history and a separate native version.
  A later editor save cannot coalesce into that write.
- R536 (`0840f8a4`) applies run ownership and taint only to the moved tree.
  A separate file discovered by the same scan stays external.
- R537 (`877fe2bb`) retains the degraded watcher and retries after a transient
  denial without requiring the user to open the directory.

The focused run passed 131 tests in 11 files on macOS. Access failures were
injected. R530 separately covers a missing drive across two boots.

## Frame grants and viewer lifetime

The review included the fixes through `6ebcd050` and `a520e0f8`. A selected version survives unrelated catalog changes. A single viewer that closes and reopens after expiration requests another grant. Mixed image candidates retain their descriptors. The redirect witness now has two independent destinations. The isolated IPv4 run has its own [measurements and limits](../testing/frame-isolation.md).

1. **Major, R517.** A desktop reconnect can preserve ordinary cached data when the dataset and sequence have not changed. The frame registry and renderer client ID still change (`main/port-broker.ts`, `core/artifacts/frames.ts`). Open a page, close it and restart the Core on the same profile. Reopen before expiry. Verify the new URL, entry document and stylesheet. A late result from the former connection must not repopulate that grant.
2. **Minor, R518.** The subscription count in `renderer/src/services/data/query-cache.ts` allowed a second viewer to see an expired URL while the first was still mounted. Keep the first page open for eleven minutes. The second viewer must receive a fresh capability and leave the first document intact.

### Corrections in frame grants

R517 (`68a28c89`) reproduced a retired document URL after an actual desktop Core
restart and two failures in the renderer. A port change invalidates grant requests
even at the same data epoch. R518 (`1faab90c`) reproduced the second viewer receiving
a stale grant. A new viewer obtains its own live page while the existing document
keeps its current form. The focused run passed 87 tests and five Electron scenarios.
The expiry case advanced the two clocks separately. The reconnect case used a fresh
Core process.

## Knowledge

Read-only review of `2981a1ad51` compared R478–R482 with the approval, wizard, replacement and recovery paths.

1. **Major, R531.** The actions to resume after a budget hold and to retry an interrupted provider delivery both lacked a unique pause identifier. In `knowledge/consent.ts` and `knowledge/index.ts` a delayed reply could therefore release a newer uncertain charge. Give two clients the original action, lose a response after one resumes and restart. Reject the second client's old action without contacting the provider.
2. **Major, R532.** `knowledge/states.ts` queued every resume as forced work. Change just a text file next to an unchanged paid scan and approve the resulting embedding estimate. The scan must not run again, and the accepted estimate should still describe the same passages. Retain the original mode across the pause.
3. **Major, R533.** In `knowledge/admission.ts`, duplicating an interrupted resync with a prior index omitted both the incomplete operation and completed parts. Keep prior search results and an independent acknowledgement for the copy. Confirm that recovery reuses completed pages and reinstates the daily schedule.
4. **Major, R534.** Quotes and early budget checks used the chunk body while dispatch also counted its headings and provider prefix. Place the cap between the two projections. Expect a resumable hold, no charge and successful continuation after raising it. Make dispatch-time budget changes recoverable too.

### Corrections in knowledge

- R531 (`cc67bc9b`) reproduced three accepted stale decisions in the Core and
  one in the simulator. Resuming now consumes the current job's public identifier.
  The stored quote also requires a match against the private input fingerprint.
  Replaying an idempotency key reuses the receipt. The focused run passed 21
  Core and 14 browser unit tests.
- R532 (`467ec75b`) reproduced a second OCR charge on an unchanged scan and a
  forced reread after losing a legacy job. A folder refresh with 1,700 changed
  headings kept its incremental mode through a quote and two locked restarts.
  All changed headings were sent exactly once. Only the original scan used OCR.
  If an older profile lost both mode and job history, the first retry is incremental.
  Reapplying the reading settings still requests a full pass.
- R533 (`b9f803b4`) reproduced an interrupted refresh copying as a completed
  index. The corrected test saw two successful OCR events for the source,
  one for the copy and one uncertain request. The original decision remained
  pending. The copy published a new index with sync due in 24 to 25 hours.
- R534 (`bedaca48`) reproduced five budget errors on the original implementation.
  The composed Markdown test sets the workspace limit one token below the price of
  the complete passage. Its synthetic price reaches the budget minimum with a
  short file. An exact budget admits the same provider input once. A second test
  distinguishes a kill or a missing provider from a resumable budget stop.
  The first estimate loop also ran past cancellation. Checking between batches
  stopped it at 64 passages instead of 192. The corrected run passed 203 tests
  with one local inference benchmark skipped.
- R540 (`716081f9`) followed two empty simulator lists through the creation
  wizard. The copy must own both the staged file and the link, independently
  of the original. R541 (`a109bd03`) reproduced two missing published vectors on
  the copy. Only exact cache hits for published content can be reused during a
  hold. A miss cannot trigger paid backfill.
- R543 (`f3e73e45`) exposed four failures during startup with a locked vault.
  A configured provider was being retired, reducing the expected 1,700 passages
  to zero. A locked decision could also be consumed. Recovery now distinguishes
  lock from disconnection, keeps the work queued across six polls and permits
  an independent backup. Check revalidation after unlock, explicit disconnect,
  text-only startup and safe mode. The recovery branch passed 112 Node tests,
  179 web tests and three browser flows without retries. Provider responses
  and the second lock in the runtime test are simulated. Desktop reopen and
  unlock use the real recovery path.
- The R545 timing regression failed at admission, at dispatch and on a
  1,527,000-token rebuild. All 20,000 token counts had run inside a write
  transaction. With `64fe861d`, the counter inside the writer stayed at zero.
  The focused checks passed 128 tests and skipped one local-model workload.
  See the [measured cost](../testing/verify-log.md#cost-of-a-provider-rebuild-quote-r534-and-r545).

## Renderer and transport parity

Read-only review of `ec46837202` included the first-round editor and localization changes.

1. **Major, R538.** Editing a pending memory changed ownership and replaced the approval. `PendingMemoryRow.tsx` disabled both actions for the new user-owned proposal while the simulator retained its original author. Edit a pending proposal alongside imported notes, refresh and answer its exact replacement approval on both transports.
2. **Major, R539.** `use-indexing.ts` allocated a full buffer before checking a file's size and allowed more than 200 uploads before the final rejection. Try one file over 100 MB and 201 otherwise valid files. Require a localized refusal before the first read, grant consumption or upload.

### Corrections in the renderer and transports

- R538 (`8f055083`) first reproduced a mismatched author and then two disabled
  buttons. An edit now replaces the approval without disabling the person's
  decision. The focused run passed 58 tests including a real import, restart and
  review through the composed client.
- R539 (`67275c12`) reproduced the first unauthorized read on both transports in
  both locales. The whole selection is checked before the first buffer allocation.
  The focused run passed 44 tests. A browser scenario rejected 201 files and then
  created an agent with a valid file and link. The single-file boundary used
  synthetic sizes. A separate test reached the pending quota of 20, cancelled
  the 19 new receipts and preserved the one already pending.

## Evidence from integration

These checks did not add an adversarial round. The L28 reporter originally
accepted a generic missing-route response on the restore path. Removing that
response left the path without a witness. The dedicated host rejection and
the absent-backup case now run separately (R542). The next run completed its
tests but the reporter still rejected the run with only 305 of 306 paths covered.
The ranking update had displaced a cancellation command. R544 keeps the
cancellation case in addition to the ranking and verifies the second refusal.

On `b32c3579`, the mock project passed 179 tests and skipped 172 including
the real side. The combined project passed 350 and skipped one. On all 306 test
paths, both transports produced validated output, stream data or a specific
typed refusal. Both transports returned validated data on 268 paths, including
67 of the 92 M4 paths. The real transport had 38 typed-only outcomes and the
mock had 20. Production excludes three test procedures. A typed refusal alone
does not exercise the permitted path on an operating system.
