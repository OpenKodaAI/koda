# M4 adversarial review, round 3

Seven read-only reviews considered blockers only. Context and frame reviewers
read commit `406c441b`. The other five reviewed integration tree `a2342954597d`
with the first two rounds of corrections and R545. Reviewers traced implementation
and tests without running them or using the network. The coordinator verified
regressions separately. No further adversarial round is scheduled for M4.

One blocker was reported in knowledge. No blockers were reported in the other
six slices. This round did not classify new major or minor findings.

## Context and provider search

No blocker found at `406c441b`. Core paths below are relative to `src/core`.

- R452, R525 and R526. Traced ownership from `api/compose/runner-context.ts:266`
  through `tools/result-store/result-store.ts:73–111`, `context/assembly/history.ts:21–36`,
  `provider-net/native-search.ts:151–180` and `context/compaction/layout.ts:109–114`.
  Checked `runner-search-origin.test.ts`, `runner-search-pages.test.ts:67–128`
  and `runner-search.test.ts:89` for repeated provider IDs, nested pages, restart,
  model changes, foreign reads and summary exclusion.
- R448 through R451, R527 and R528. Checked `context/compaction/{execute,summary,plan,layout,restore,persist}.ts`
  and `api/compose/{m4-summary,m4-compaction}.test.ts` for displaced turns,
  separate billing keys, bounded retries, attachment estimates, whole turns,
  restored skills and idle usage after switching.
- R453 and R454. Traced `api/compose/runner.ts:158–171`, `runner-summary.ts:20–46`,
  `engine/runner/driver.ts:176–184` and `context/compaction/service.ts:83–151`.
  Checked budget and approval rejection, recovery and queue release in
  `runner-summary-budget.test.ts` and `m3-integration.test.ts:545`.
- Reviewed S7 and S14 in `test/contract/{m4-context,m3-budget}.contract.ts`,
  L06 AC 70 and 64 in `runner-tools.test.ts:764,810` and `recovery.test.ts:642`
  and the chat commands and summary bindings in `chat-commands.ts:183,236`
  and `SummaryLink.tsx:57`.

## Memory and skills

No confirmed blocker. References are relative to `src/core`.

- Reviewed owner attribution, replacement approval identity and transcript
  settlement in `memory/library.ts:87–116`, `memory/proposals.ts:123–233`
  and `api/compose/libraries.ts:40–63` including R538. Traced pending skill
  inspection in `skills/approvals.ts:26–61,140–200` and recall candidates
  in `memory/ranking.ts:79–82`. Checked `m4-memory-cards.test.ts:65`,
  `m4-proposals.test.ts:221` and `memory/recall.test.ts:194`.
- R519 through R522. Reviewed opt-out revisions in `skills/enabled.ts:7–38`
  and `api/compose/libraries.ts:143`, import identity in `agents/package-review.ts:137–163`
  and `transfer-commit.ts:44,108`, durable revisions in `memory/revision-counter.ts:16–38`
  and repairs in `memory/backfill.ts:32–70`. Traced cases in `m4-slash-skills.test.ts:112`,
  `m4-transfer.test.ts:46`, `memory/library.test.ts:169–184` and
  `memory/startup.test.ts:65–100`.
- Reviewed RPC routes, audience, tool reads, gated writes and script trust in
  `api/routes/context-libraries.ts`, `context/assembly/resources.ts:84`,
  `tools/context/skills.ts:36–80`, `skills/queries.ts:103–187`,
  `memory/recall.ts:26–36,91–138`, `memory/writes.ts:111–217` and
  `skills/changes.ts:256–270`.

## Storage and agent transfers

No confirmed blocker. Core references below are relative to `src/core`.

- R460, R464, R514, R520 and L06 AC 61. Checked client binding, explicit choices,
  model and skill verification, rollback and replay through `api/compose/agent-transfer.ts:21–49`,
  `storage/import-agents.ts:111–151`, `agents/transfer.ts:78–121`,
  `agents/transfer-commit.ts:137–171`, `use-archive-import.ts` and
  `AgentImportReview.tsx`. Reviewed the archive, transfer, round trip and
  history import tests, including `m4-archive.test.ts:227`.
- R461, R462, R512 and R513. Traced retained vector accounting in
  `storage/{retained-vectors,agent-quota,agent-recount,accounting}.ts` and
  `knowledge/{admission,write}.ts`. Reviewed duplicate uploads, overage rollback
  and retry, changed output directories and recovered eviction. Agent duplication
  copies the limit and schedules reuse after measurement. Import checks allocation
  at commit. Large history tests do not measure peak RSS during the final transaction.
- R463. In `src/main/legacy/local-storage.ts` and `reader.test.ts:119`, recreated
  metadata preserves the deletion threshold for both settings keys.

## Attachments and local artifacts

No confirmed blocker. Core references below are relative to `src/core`.

- R467 through R470 and R537. Traced agent lifecycle, signed roots, unlock,
  watcher replacement, absence, denial and shutdown through
  `api/compose/content.ts:51–80,200–214,236–242`, `artifacts/watchers.ts:76–94,122–185`
  and `scanner.ts:86–99`. Reviewed `m4-live-artifacts.test.ts:115–223`.
- R469, R535, R536 and L08 AC 27. Reviewed native changes, accounting,
  destination discovery, versions and attribution in `tools/files/output.ts:72–89,97–144`,
  `artifacts/scanner.ts:51–85,100–133`, `registry.ts:82–91,138–190` and
  `m4-move-artifact.test.ts:51–163`. Checked prior roots and file identity
  in `paths.ts:61–102` and system actions in `commands.ts:49–123`.
- R471 and R472. Checked recording grants, callers, the twenty retained images
  and discarded audio in `uploads/transcripts.ts:59–119`,
  `api/compose/runner-context.ts:325` and `m4-attachment-selection.test.ts:82–216`.
- R509 and R510. Traced receipt ownership, cancellation, conversation checks,
  speech commit and replay, budget and stop controls in `uploads/{intake,receipts,blob-owners,voice}.ts`
  and `api/compose/{content-access,media-policy}.ts`. Reviewed `use-dictation.ts`,
  `m4-voice.test.ts` and `m4-uploads.test.ts`. M6 owns scans after CLI execution.

## Frames and grants

No blocker found at `406c441b`.

- R473, R474, R517 and R518. Reviewed version selection in `ArtifactPreviewBody.tsx:28–32,104–110`,
  per-viewer ownership in `services/data/frame-view.ts:14–48` and the expiry and
  port checks in `query-cache.ts:226–243,348–360`. The six cases in
  `WebPageView.test.tsx:42–164` include concurrent viewers, offline retention
  and reconnection during the same epoch.
- R475 and R476. Checked responsive image candidates in `src/core/artifacts/preview.test.ts:29–49`
  and the 302 response, completion counter and subsequent approved request in
  `e2e/electron/frame-network.ts:20–24,88–89,188–190`.
- Checked client registration in `src/core/api/compose/file-host.ts:61–132`,
  composition in `content.ts:160–196`, permissions in `src/core/artifacts/create.ts:33–82`,
  snapshots in `frame-source.ts:16–55` and chunk authorization in `frames.ts:73–114`.
  Traced native drops in `src/preload/drop-grants.ts`, session restrictions
  in `src/main/hardening.ts:60–148`, registration in `local-frames.ts`, lease
  checks in `frame-access.ts` and device rendering in `SrcdocFrame.tsx`.
  The [network observations](../testing/frame-isolation.md) cover selected
  Linux IPv4 destinations. Production MCP and paired-device coverage depend
  on M5 and M10.

## Knowledge and paid media

**Blocker, R546.** A device with management permission could trigger repeated OCR
charges for an unchanged file by sending `transcribeMedia: false`. The patch
retained the installed paid model in `src/core/knowledge/admission.ts:34–42`.
The command in `index.ts:94–102` forced ingestion, bypassing the fast paths in
`plan.ts:75–81,99`. The previous success had cleared the paid checkpoints in
`states.ts:122`. The same sequence could repeat a transcription with
`readImages: 'off'`. The regression must exercise the actual router using a
management principal. Repeat both settings against an indexed item and disable
one reader in a mixed source. Assert no charge for the unchanged other reader.
L13 §3 permits rereading affected documents only.

### Verification of R546

The five initial failures included three paid OCR requests for a single page
after two remote edits, two successful transcription records instead of one,
a second scan in a mixed folder, a replaced pause token and no local-only gate
for the new action. Three web checks reproduced a lost mock pause, missing
explicit reread and a blocked remote edit. A second control showed that an
offline image provider could prevent turning transcription off. The real
router and simulator both failed that control.

The correction in `73b11361` compares the effective settings, leaves an
equivalent patch untouched and stores which reader changed across the pause
and reboot. The UI sends the changed fields. The explicit local reread creates
a fresh decision for a scan above the confirmation threshold. An unchanged
save preserves the existing decision. The original recovery test now checks
both steps and rejects the superseded identifier. Paired clients cannot
request the explicit reread. No existing reader was removed.

The focused run passed 180 cases. After integration, 221 cases
passed in the combined check. The tests use an in-process device principal
and local HTTP providers. Actual device pairing belongs to M10.

## Renderer and transport parity

No confirmed blocker.

- R483 through R485 and R538. Traced stale editors, reconnection and preferences
  in `test/contract/m4-libraries.contract.ts:159`, `library-reconnect.test.tsx`
  and `context/skills.test.ts:130–137`. Checked the replacement approval through
  `PendingMemoryRow.tsx`, `MemorySection.test.tsx:101–132`, `compose/libraries.ts`
  and `m4-transfer.test.ts:214–238`. The superseded ID is rejected independently
  of the import queue.
- R486 and R487. Reviewed confirmations, progress, cancellation, manifest changes
  and translated messages in `LocalDownloads.tsx`, `KnowledgeConsent.test.tsx`,
  `KnowledgeDetails.tsx:56–59,120` and `KnowledgeDetails.test.tsx`.
- R539. Checked validation before reading bytes in `KnowledgeFiles.tsx` and
  `use-indexing.ts`, the wizard mapping in `services/views/agents.ts:190–209`,
  draft exclusion in `use-create-agent.ts:44` and both locales. The boundaries
  in `KnowledgeSelection.test.tsx` use synthetic metadata.
- R531 and R540. Traced `KnowledgeResume.tsx`, `knowledge/index.ts:49–59`,
  `consent.ts:99–105`, `mock-core/handlers/agent-create.ts:132`,
  `context/library.ts:91–119` and `context/knowledge.test.ts`. Checked pause
  identity and separate copied file references with host copies disabled.
- R542 and R544. Checked `test/contract/matrix.ts` for generic failures and
  `behaviour.contract.ts:125–145,330` for cancellation independent of ranking.
