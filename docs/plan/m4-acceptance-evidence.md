# M4 acceptance evidence index

Scope follows the [M4 work breakdown](m4-work-breakdown.md) §§2.1, 3.1, 3.6, 3.8 and 5.2.
The initial inventory at `81060bfb` was compared with the integrated branch at `dedaba7e`.
Additional checks below identify their implementing commits.
The tables locate assertions. Only the focused results below cite executions. Candidate
runs, platform results, review disposition and the close decision belong in the exit record.

## Contracts and clients (§§2.1 and 3.6)

All 90 proposed names match `src/contracts/context-data-meta.ts` at version 0.5.0.
They cover memory (14), skills (19), knowledge (20), uploads (5), blobs (2), voice (3),
artifacts (13), context (5), agents (6), frames (1), profile (1) and app (1).
`storage.importAgents` and `storage.recount` retain 0.2. These 92 paths have route entries
in `src/core/api/routes/{context-accounts,context-libraries,context-media,storage}.ts`.
`api/compose.ts` supplies the services, including `compose/agent-transfer.ts` for import.
The mock combines `services/mock-core/implemented.ts` with `context/index.ts`. Its expected
inventory is 216 + 90 = **306** test paths and **303** production paths after removing
`test.fakeModel.load`, `test.fakeModel.calls` and `test.crash`.

| Contract cases in `test/contract` | Success and refusal paths to distinguish                                                                                                                                                                                                                                    |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `m4-context`, `m4-libraries`      | Manual compaction and history, revisions, indexing and skill versions. Both legs expect errors for `memory.reviewImported`, `skills.resolveExternalEdit` and `knowledge.{sourceBrowse,connect,updateSelection,addLink,addRepo,retry,resume}`.                               |
| `m4-files`                        | Bounded reads, avatar, immutable versions, frame registration, rename, search removal and undo. Headless open/reveal expect `rpc.forbidden`. Both legs exercise errors for `voice.{transcribe,speak}` and `memory.resumeEmbedding`.                                         |
| `m4-import`, `m1-storage.ts`      | Virtual picker, cross-client denial and one-use commits. Headless expects `core.no_host` for picker and skill export, `export.cancelled` for agent export, and invalid grants or reviews for uploads, folders and imports. Check the mock import job and both recount jobs. |

Run the full matrix on both legs using the [L28 reporter](../spec/logic/L28-testing-quality.md#54-contract-tests-mock-core-versus-real-core).
Only passed cases count. Opening a stream or receiving `rpc.not_found` alone is
insufficient. Exercise the dedicated `storage.restore` host gate as well as the
absent-backup case. In `m4-library` (`8e37b90c`), a desktop client with a fixture
host indexes a folder and round-trips a skill archive. A different client cannot
redeem the grant or commit the review. `knowledge/pipeline` and `skills/archives`
exercise their services directly. Explicitly distinguish these from native OS checks.

## Permitted paths outside the headless matrix

The combined matrix on `ce10d4ab` covers 90 new procedures plus `storage.recount`
and `storage.importAgents`. It returned validated data on both sides for 67 of
these 92 procedures. Recount succeeded on both. Import returned a grant error
in the headless Core and succeeded through the composed desktop client.
The remaining 25 have at least one typed-only result. The following table
identifies complementary permitted calls and their boundaries. These tests
do not count toward the number of headless success results. Paths beginning
with `m4-` are in `src/core/api/compose`. Other paths are relative to
`src/core`. All filenames omit `.test.ts`.

| Procedures                                                                           | Permitted case                                                                                                                                                                | Substituted effect                                                                  |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `agents.export`, `agents.importStage`, `agents.importCommit`, `agents.importDiscard` | `m4-transfer` writes an archive, stages and commits a new copy, discards a review and rejects reuse.                                                                          | Save and open dialogs                                                               |
| `storage.importAgents`, `app.pickGrants`, `uploads.fromPaths`                        | `m4-archive` stages a backup for its owner. `m4-uploads` supplies local files and rejects reuse from the same and other windows.                                              | File chooser                                                                        |
| `artifacts.open`, `artifacts.reveal`                                                 | `m4-block-media` resolves one tracked PNG twice and verifies both host calls. `artifacts/lifecycle` checks executable and page policy.                                        | OS viewer and file manager                                                          |
| `knowledge.addFolder`, `knowledge.addRepo`                                           | `m4-library` indexes a directory and the committed version of a local Git document.                                                                                           | Directory chooser                                                                   |
| `knowledge.addLink`                                                                  | `knowledge/pipeline` exercises the service with fetched text.                                                                                                                 | HTTP response                                                                       |
| `knowledge.sourceBrowse`, `knowledge.connect`, `knowledge.updateSelection`           | `m4-connector-selection` changes a Drive folder, restarts and processes an empty delta. `knowledge/sources` covers revocation, reconnection and MCP refresh.                  | Account enumeration and provider responses. M5 owns authorization and vendor calls. |
| `knowledge.resume`, `knowledge.retry`                                                | `m4-folder-resume` and `m4-recovery-knowledge` reuse a decision once and recover a failed job.                                                                                | Provider responses                                                                  |
| `memory.reviewImported`, `memory.resumeEmbedding`                                    | `m4-transfer` submits an explicit rejection and checks that the imported note leaves the review queue. `memory/embeddings` resumes the embedding service with a priced model. | Provider and model                                                                  |
| `skills.export`, `skills.importStage`, `skills.importCommit`                         | `m4-library` exports a real skill archive and validates its one-use review.                                                                                                   | File chooser                                                                        |
| `skills.resolveExternalEdit`                                                         | `skills/materialize` accepts an external file revision through the service.                                                                                                   | Local fixture directory                                                             |
| `voice.speak`, `voice.transcribe`                                                    | `m4-voice` records usage and validates the resulting audio and transcript.                                                                                                    | Loopback provider                                                                   |

### Supplementary router checks

**R547, `0fe211bb`**. Before the desktop fixture supplied the two OS
handlers, the permitted call stopped at `core.no_host`. Both calls now reach
the expected OS boundary with the exact same file. The focused group passed
71 tests. The fixture records OS requests without launching another application.

**R548, `d6903a8e`**. The first reproduction read the previous document while
sync was still active. Waiting until completion showed a separate error. After
changing the selected folder, the listing contained both the old and new documents.
The adapter had treated an empty list of deletions on a fresh enumeration as
a continuation. Its unit test also failed. The corrected route kept one new
document, retained it over restart and made no additional content fetch during
the empty delta. The focused group passed 68 tests using a simulated Drive
account connected at the knowledge factory. The production account source
and the live provider protocol belong to M5.

## Upgrade and recovery (§2.3)

The ten M4 migrations run from `20261222000000` to `20261222000900`.
The first six shipped in the integration freeze at `39b4395a`. Four additive
steps followed for skill history, artifact origins, untracked file fingerprints
and tool result images. None of the six original files changed. Paths in the
following table are relative to `src/core`.

| Check                             | Cases                                                                                                                                                                                                                                                                                                         |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fresh and populated installations | `db/migrations/m1-schema.test.ts` checks every registered base table. `m4-schema.test.ts` upgrades M3 agents and sessions, runs twice and inspects backup, checks, foreign keys, FTS, eviction records, artifact roots and result image ownership.                                                            |
| Rollback and downgrade            | `db/migrate.test.ts` tests a newer database, a changed checksum, low space and invalid IDs. `db/migrations/m4-schema.test.ts` checks rollback after partial FTS creation.                                                                                                                                     |
| Trusted schema and dynamic tables | `storage/schema-hash.test.ts` compares hashes against the static schema, including legacy and current vector metadata. `memory/ranking.test.ts` restores a compacted copy. `api/compose/m4-knowledge-restore.test.ts` calls the backup and restore commands and checks ownership with and without sqlite-vec. |
| Authority                         | `guardrails/limits/limits.test.ts` checks signed settings. `agents/create.test.ts` checks default permissions. `api/compose/m4-live-artifacts.test.ts` checks signed roots. `m4-transfer.test.ts` and `m4-uploads.test.ts` require the originating client and a fresh grant.                                  |

## Acceptance titles (§3.1)

The 186 distinct identifiers in the 13 documents have title references at the snapshot.
Use §3.1 for the exact ID sets. Entries below are a covering set of test files, relative
to `src/core` with `.test.ts` omitted unless specified. A title can cover multiple IDs.

| Area                | IDs | Where to inspect titles                                                                                                                           |
| ------------------- | --: | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| D accounting        |   4 | `storage/{agent-quota,accounting}`, `api/compose/m3-integration`                                                                                  |
| E embeddings        |   8 | `memory/{embeddings,ranking}`                                                                                                                     |
| U uploads           |  14 | `uploads/{attachments,blobs,intake,media,bridge,avatar}`, `provider-net/model-media`                                                              |
| M memory            |  33 | `memory/{writes,recall,host,library,consolidate}`                                                                                                 |
| S skills            |  26 | `skills/{library,materialize,writes,archives,discovery,script-trust,builtins}`                                                                    |
| A artifacts         |  21 | `artifacts/{lifecycle,preview}`                                                                                                                   |
| K knowledge         |  32 | `knowledge/{pipeline,sources,retrieval,media,folder}`                                                                                             |
| I import            |   8 | `agents/{transfer-archive,transfer,transfer-roundtrip}`, `engine/history-import`, `knowledge/pipeline`, `api/compose/{history-steps,m4-transfer}` |
| F frames and grants |   8 | `e2e/electron/frames.electron.ts`, `src/main/frame-protocol.test.ts`, `artifacts/lifecycle`                                                       |
| X context           |  28 | `context/assembly/assembler`, `context/compaction/{service,layout,summary,runtime}`                                                               |
| T tools             |   3 | `tools/context/{catalogue,policy}`, `tools/files/output`                                                                                          |
| P preferences       |   1 | `e2e/electron/legacy.electron.ts`                                                                                                                 |

The `pnpm check` report at `dedaba7e` named 610 of 1,360 criteria. Comparing the
missing IDs with the M3 closing record at `9113e553` accounts for all 186 above.
The extra title is L30 AC 27. In `src/renderer/src/services`, `transfers.test.ts`
and `data/hooks.test.tsx` check bounded reads, eviction and lock using the PWA adapter.
M10 owns an installed PWA and encrypted device transport. Two checklist-only entries
and 748 missing identifiers are outside the named total.

## Composition (§3.8)

Bare test names below use `src/core/api/compose/*.test.ts`. Contract and Electron names
refer to `test/contract/*.contract.ts` and `e2e/electron/*.electron.ts` respectively.

| Flow                     | Evidence to rerun together                                                                                                                                                                                                                                        | Variant to verify on the candidate                                                                                                                                                                                        |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Upload and replay        | `m4-uploads` with and without text, forked audio and revoked URLs. `m4-attachment-selection` (`7e9611f8`) covers scoped queue/steer and seeded pruning before billing. Electron `chat-context` switches models.                                                   | Follow one attachment from degraded to native input through replay. Check bytes, exposure, deletion and stale preview denial on that same history.                                                                        |
| Marked file to proposals | `m4-knowledge` checks the exact item, document and chunk URL, provenance and independent cards. `m4-proposals` checks denial and next-session injection. `runner-search` checks live tool history.                                                                | Rerun edited, superseded and deleted proposals with `m4-memory-cards` (`6e7b8b4d`) and verify the next frozen request.                                                                                                    |
| Grant to imported fork   | `m4-transfer` and `m4-archive` exercise window ownership, review, remapped replies, voice, restart and inherited taint. `m4-history-size` (`923b30c0`) adds bounded replay.                                                                                       | Verify private review cleanup and rollback on a corrupt later record, revoked source authority, index and usage after restart.                                                                                            |
| File tool to restore     | `m4-block-media`, `m4-image-lifetime`, `m4-recount`, contract `m4-files`, Electron `chat-context` and `frames`.                                                                                                                                                   | Correlate the same artifact ID, feed cursor, viewer scope, search invalidation and quota across rename, trash, restore and reboot. Include `m4-move-artifact` and `m4-live-artifacts` (`893e8a24`).                       |
| Priced history           | Real contract **S7** in `m4-context` checks automatic and smaller-window summaries, paired tools, transcript and ledger after restart. **S14** in `m3-budget` holds and releases the same run. `m4-compaction` (`5e6e94ed`) adds scheduled and rejected switches. | Rerun `runner-tools` for L06 AC 64 and 70, `recovery` for AC 64 after external Retry. Rerun contract `m3-recovery` for the stale form, explicit resume and one delivered answer after restart (L06 §6.1, R495).           |
| Worker recovery          | `m4-knowledge`, `m4-billed-media` and `m4-recovery-knowledge` (`edadcb93`) cover pre-send, uncertain charge, checkpoint and lease recovery. `uploads/blobs` and `storage/blob-store` exercise repair and GC.                                                      | `m4-knowledge-restore` (`65342ea0`) follows the weekly reference repair through garbage collection and tests scoped lookup with and without sqlite-vec. `m4-vector-quota` (`ecadcbd2`) covers retained-vector accounting. |

## Focused results and boundaries (§5.2)

First-round reports record successful focused runs for compaction (`5e6e94ed`),
memory (`6e7b8b4d`), knowledge (`de9ed2ab`), retained vectors and history (`923b30c0`),
watchers and moves (`893e8a24`), and attachment selection and device snapshots
(`a520e0f8`). Electron reports cover the macOS legacy profile (`e11e1398`) and Linux
arm64 HTTPS redirect (`c2d1f0fe`). The latter observed the approved redirect, zero
connections to the denied listener and the original widget still running.

On macOS, the R495 branch (`f80d874c`) passed the focused real contract project
including S7, S14 and `m3-recovery`. With automatic resume disabled, the first
post-resume request reported the failed call. Only the new form accepted an answer.
One `input.answered` event and one matching tool result survived the stale and duplicate
attempts. The focused Node run on the same Core passed L06 AC 64 (paused skip and
all five external Retry states) and 70 (Stop with an unknown send). AC 19 is Linux-only.

L30 §§5.6 and 5.9 record **23/32** rows, counting 14 UI/device rows once and nine
migrated rows including row 9. The viewer in row 3 stays UI-only. The independent
production glob in the ratchet counts **50** literal matches across 39 files.
One is an example in a comment in `services/use-resource.ts`. Counting TypeScript
call expressions gives **49** uses in 38 files. A use can collect several
queries, including reads already routed through the Core.

The [verification log](../testing/verify-log.md#m4) records the measurements and misses.
The [frame isolation record](../testing/frame-isolation.md) separates packet-level
Linux evidence from platform-specific and simulated checks. The [manual checklist](../testing/manual-checklist.md#context-checks-on-reference-devices)
records the remaining device and account work.

Use the §5.2 checklist for migration, security, performance and release gates.
§5.3 names later owners for genuine connectors, runtimes, automation, devices and
packaging. Their future passes leave all M4 fixture, grant, charge, approval and
recovery obligations open until demonstrated.
