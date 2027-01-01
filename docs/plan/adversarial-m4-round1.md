# M4 adversarial review, round 1

Seven independent read-only reviews covered the M4 surfaces below. Each reviewed a fixed
slice before the corresponding fixes. Some snapshots preceded the final wiring for other
slices. Implementation regressions and checks are recorded separately from these findings.
The first pass returned two blockers, 27 major findings and seven minor findings. The threshold and upload exposure regressions found during integration have separate
tests and decisions (R466 and R499).

| Slice                           | Blocker | Major | Minor | Total |
| ------------------------------- | ------: | ----: | ----: | ----: |
| Context and provider search     |       2 |     5 |     0 |     7 |
| Memory and skills               |       0 |     3 |     1 |     4 |
| Storage and agent transfers     |       0 |     4 |     1 |     5 |
| Attachments and local artifacts |       0 |     5 |     1 |     6 |
| Frames                          |       0 |     2 |     2 |     4 |
| Knowledge                       |       0 |     5 |     0 |     5 |
| Renderer and transport parity   |       0 |     3 |     2 |     5 |
| Total                           |       2 |    27 |     7 |    36 |

## Context and provider search

| #   | Severity | Reproduction before the fix                                                                              | Regression requirement                                                                                                            | Commit           |
| --- | -------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| 1   | Blocker  | A cross-model compaction sent native search receipts inside the summary prompt.                          | Preserve the reply and taint. Strip provider-only evidence before mapping or reducing. Reuse the receipt only for the same model. | R452, `0c34435d` |
| 2   | Blocker  | Both manual and automatic summaries made two requests after the budget should have stopped the next one. | Check each request with current agent, root, run and period attribution. Test the no-owner case and the live extension path.      | R453, `020a0d38` |
| 3   | Major    | Stopping an approval wait with a scheduled manual job kept the next message queued.                      | The waiting run owns its scheduled work. Stop releases the claim and lets the next run dispatch.                                  | R454, `d3b7b7e0` |
| 4   | Major    | A recent upload prevented useful manual work. A small prior provider count hid work needed on switch.    | Size the full visible prompt with tools, uploaded media and retained history for both paths.                                      | R448, `cfa2159b` |
| 5   | Major    | Fallback retained one out of ten turns after summary failure.                                            | Preserve the longest fitting suffix of whole turns with required high-priority context restored.                                  | R449, `16a73d95` |
| 6   | Major    | A previously invoked skill lost its instructions after four more turns.                                  | Restore the original visible successful skill result when it is covered by compaction.                                            | R450, `c13b8e77` |
| 7   | Major    | Between sends, usage lost its categories and model changes kept the previous context window.             | Project categories from the assembled input and invalidate stale limits at the switch.                                            | R451, `5e6e94ed` |

The composed cases use a real disposable Core with scripted HTTP responses. A
separate paired case showed that the numeric 50% threshold read from SQLite was
ignored. R466 (`24a70e79`) covers both sides of the boundary.

## Memory and skills

| #   | Severity | Reproduction before the fix                                                     | Regression requirement                                                                                                                                                     | Commit                                   |
| --- | -------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| 1   | Major    | A user edit to an unpinned proposal left its author as the agent.               | Attribute the edited version to its editor, replace the decision and preserve provenance.                                                                                  | R456, `d3902558`                         |
| 2   | Major    | A pending skill change could open the previous active revision.                 | Inspect the proposed instructions, file list, text and hashes by the exact approval ID. Repeat after restart, forbid other principals and refuse the preview once settled. | R459 and R465, `edf1b8f4` and `e29d2e4c` |
| 3   | Major    | The first note requested a paid query embedding without any candidate to match. | Skip similarity inference on an empty eligible set. Preserve embedding for indexing and later comparisons.                                                                 | R457, `ed643a5e`                         |
| 4   | Minor    | Superseded or deleted proposals left an open transcript card after restart.     | Settle the matching card with the decision, including rollback after a failed card update.                                                                                 | R458, `6e7b8b4d`                         |

The local review is read-only. Displaying a script as plain text cannot trust or execute it.
The initial memory and composition checks passed 159 tests in 22 files. The skill tests
also exercised the permission gate with an expired review and the wrong caller.

## Storage and agent transfers

| #   | Severity | Reproduction before the fix                                                                                             | Regression requirement                                                                                                                                  | Commit           |
| --- | -------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| 1   | Major    | Export and preview retained complete conversation histories in JS memory.                                               | Stage length-checked history records with a private review index. Revalidate before replay, on replay and after a rollback caused by a changed file.    | R460, `923b30c0` |
| 2   | Major    | A restart without the vector extension permitted a recount to replace retained usage with zero.                         | Validate the shadow layout and count each owned occupied slot. Keep the earlier measurement if the layout cannot establish ownership.                   | R461, `ecadcbd2` |
| 3   | Major    | A valid long provider reference was rejected for the primary or failed response validation after committing a fallback. | Round-trip both references through review, insertion, restart and re-export. Validate the returned view before consuming the review in the transaction. | R464, `14f8a933` |
| 4   | Major    | A recent quota total could survive a restart against a different effective output root.                                 | Treat the prior projection as unknown until confirmed. Decline positive growth against that stale total.                                                | R462, `7c0c9417` |
| 5   | Minor    | A new origin record after a tombstone resurrected cleared preferences.                                                  | Retain the original cutoff across recreation, merge the table and journal, preserve only later settings.                                                | R463, `e11e1398` |

The storage subset passed 486 tests in 55 files. The separate legacy checks passed
25 tests and two Electron scenarios. In an isolated test with a V8 heap limit of
293,601,280 bytes the real importer processed 5,600 messages containing 320,320,000
bytes of text. The largest sampled heaps for staging and import were 109,241,144 and
127,996,816 bytes. A second client finished 124 reads while staging. The final
synchronous write took 11.286 s. That measurement excludes total process RSS and
does not establish responsiveness during the final transaction or capacity at 64 GiB.
See [ADR 0045](../adr/0045-archive-history-staging.md) and the M11 writer-stall follow-up.

## Attachments and local artifacts

| #   | Severity | Reproduction before the fix                                                                                    | Regression requirement                                                                                                 | Commit           |
| --- | -------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ---------------- |
| 1   | Major    | An agent created after boot had no native watch. Moving the configured root could leave its old watcher alive. | Follow verified creation, location and archive commits. Rebind after the effective root changes.                       | R467, `ae5b44a3` |
| 2   | Major    | Artifacts stayed present after restart with the configured drive absent.                                       | Reconcile signed absent roots, then recover when the mount returns.                                                    | R468, `6405bf41` |
| 3   | Major    | A native move created a second artifact on ordinary and deep destinations.                                     | Commit the exact move under the catalog lock and preserve the identity and version history.                            | R469, `e8099aaf` |
| 4   | Major    | Reassembly lost the recording owner's identity for transcription.                                              | Keep the grant attached to the principal across a steer. Recheck active read permissions and reject unrelated callers. | R471, `18f2477d` |
| 5   | Major    | A partially retained message still converted a discarded attachment.                                           | Deliver all 20 active images, skip the pruned recording and record only the current one in usage.                      | R472, `7e9611f8` |
| 6   | Minor    | An overflow left the watcher silent past the one-minute recovery window.                                       | Trigger the first reconciliation within one minute of a live watcher error.                                            | R470, `893e8a24` |

The four watcher and catalog findings produced five failing cases on the original
implementation. The focused rerun passed 317 tests in 34 files. The separate attachment
and assembly suites passed 184 tests in 33 files. The SDK emitted a deprecation warning
for a legacy user-image content part. The HTTP fixture observed the selected images.

## Frames

| #   | Severity | Reproduction before the fix                                                                              | Regression requirement                                                                                                                                | Commit           |
| --- | -------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| 1   | Major    | Updating B reminted the page capability for A, replacing its DOM.                                        | Hold A's state and URL for the selected version across unrelated catalog updates.                                                                     | R473, `d5917378` |
| 2   | Major    | Opening a cached page after eleven minutes reused a ten-minute URL.                                      | Apply the original mint time before mounting and recover from an unavailable grant.                                                                   | R474, `d5917378` |
| 3   | Minor    | A mixed responsive list skipped local siblings after a data URI. A comma in a file name lost its prefix. | Parse both candidate orders, preserve descriptors and data URIs, inline eligible siblings and report missing ones. Stored snapshots remain immutable. | R475, `a520e0f8` |
| 4   | Minor    | The permitted HTTPS fixture always returned 200, so the original test never witnessed a redirect.        | Finish a real 302, count both endpoints, retain the original DOM and allow a subsequent permitted request.                                            | R476, `c2d1f0fe` |

The page and cache checks passed 63 tests. The responsive image checks passed 76 tests.
With retries disabled, the ordinary Electron case and both Linux loopback lab cases
passed. Two DNS controls, one TCP control and one UDP control were observed. The
blocked endpoint received zero accepts and zero requests. These are instrumented
listeners in the isolated test network. They do not cover arbitrary host traffic.

## Knowledge

| #   | Severity | Reproduction before the fix                                                                                                              | Regression requirement                                                                                                                                         | Commit                                               |
| --- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| 1   | Major    | Approving 201 scanned pages also authorized 1,000,001 embedding tokens. A replacement source with the same price could inherit approval. | Bind the estimate to work, source revision, model and price. Confirm the second operation independently. Do not convert a budget retry into consent.           | R478 and R488, `edadcb93`, `f9118819` and `e3e475e6` |
| 2   | Major    | Duplicating a two-page interrupted initial scan repeated paid work.                                                                      | Carry the pending warning and reusable completed work to the copy. Require a local retry decision before a new call.                                           | R479, `edadcb93`                                     |
| 3   | Major    | The fifth expired lease left an item busy without a runnable job.                                                                        | Reconcile exhausted ingest and sync separately at boot. Keep the previous index available after failed sync. Prefer an unfinished paid-delivery warning.       | R480, `edadcb93`                                     |
| 4   | Major    | Standalone images and audio could be rejected before users reached the reading controls.                                                 | Select the reader before submission. Use the same consent rules in creation and editing. Validate files and claim them atomically during creation.             | R481, R490 and R491, `229dee70` and `dd46e293`       |
| 5   | Major    | Once the 31-day cache was removed, editing one paragraph submitted all 50 again and copying the agent repeated embedding.                | Reuse durable active-space vectors on sync and duplication before estimating or sending missing passages. Do not silently borrow an unrelated owner's vectors. | R482, `de9ed2ab`                                     |

The recovery and vector tests initially failed ten assertions. The rerun covered 152 tests in
27 files, including RPC, SQLite, restart, PDF worker and loopback provider checks. The large
token count used a controlled size in the memory port. It did not send a million-token
request to a real vendor. The contract and wizard tests also verified that an invalid model
leaves the same upload available for another attempt.

## Renderer and transport parity

| #   | Severity | Reproduction before the fix                                                                  | Regression requirement                                                                                                                                    | Commit           |
| --- | -------- | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| 1   | Major    | Saving text from an old editor widened a skill after another window restricted it.           | Version scope changes, show a stale-draft notice after reconnect and reject the old write on both transports.                                             | R483, `9fff31ce` |
| 2   | Major    | Both buttons sent agent-written memories to the import-only command.                         | Use the exact approval ID from the pending list after restart. Accept and reject both combinations of agent proposal and import, then verify both queues. | R484, `885d8aca` |
| 3   | Major    | The mock lost disabled preferences on rename and revived them after an ownership round trip. | Track opt-outs by ID and project current names. Moving into agent ownership clears the opt-outs.                                                          | R485, `9fff31ce` |
| 4   | Minor    | Selecting local OCR started a download without prior manifest disclosure.                    | Display the manifest source and byte count, progress and recovery. Cancel before the command.                                                             | R486, `edad9a49` |
| 5   | Minor    | The Portuguese document list printed internal states and skip codes.                         | Localize known states and render a translated fallback for unknown reasons.                                                                               | R487, `c856bde4` |

The skill change passed 12 dual-leg library contract cases and the disconnected editor test.
Both mixed-queue cases initially issued zero approval calls. The updated queue and
composition tests passed 37 cases in three files. The desktop flow uses persisted IDs,
with no matching by title or issued order.
