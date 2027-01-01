# M4 — Context, knowledge and files

**Planning baseline** `9113e553`. For results and verification boundaries, see the [exit gate](#52-exit-gate).
Use the [handoff](handoff.md), [milestone plan](logic-phase.pt-BR.md), [M3 carry-over](m3-work-breakdown.md#53-deferred-explicitly-with-owner-milestone)
and [decisions R243 onward](../spec/logic/RECONCILIATION.md). AC numbers refer to §10 of the
named [logic document](../spec/logic/L00-overview.md). The [team brief](m4-team-brief.md) records the freeze and package assignments.

## 1. Baseline and scope

The user must be able to teach an agent, attach material, inspect what filled a conversation,
recover context without losing history, find the resulting files and transfer an agent without
transferring authority. Cover these paths through desktop IPC and the headless contract. Preserve
the web simulator under mock transport only.

| Starting point from the M3 gate                                                                   | M4 delta                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Contract 0.4.0, 214/216 paths served on each test leg, three test-only paths                      | Serve both storage stubs and every new procedure on both legs. Recount advertised paths separately from exercised successes and production paths.                                                                       |
| L30 §5.9 accounts for 22/32 rows                                                                  | Migrate mixed row 9. Row 3 is already UI. Feed its viewer, chat, agent and settings surfaces without double-counting them. Target 23/32.                                                                                |
| 423/1,360 named, two manual, 935 missing test identifiers and 100 missing verification references | 186 primary gaps in §3. With a stable denominator and no losses this yields at least 609 named and at most 749 missing identifiers. Remeasure after spec edits.                                                         |
| M3 headless S14 and L06 AC 64/70 exist                                                            | Keep `test/contract/m3-budget.contract.ts` with `connectFakeCloud` and `api/compose/{runner-tools,recovery}.test.ts`. Rerun through the changed runner and verify priced usage, kill, stop, restart and queued history. |

### 1.1 What to extend

- `core/context` has the assembler, frozen turn blobs, slash commands, token calibration and snapshots.
  `api/compose/runner-context.ts` already reconstructs step groups from redacted sent results, rechecks
  visibility after asynchronous reads and currently supplies null reasoning, project instructions,
  handoff summary and trigger payload. Preserve those history checks. Connect the M4 sources and
  provide tested inputs for later producers. Activate thresholds formerly computed only.
- `contracts/rpc/context.ts` exposes `chat.slashCommands` only. `ContextUsageSchema` already goes to
  `agents.live`. `sessions.send` accepts ten upload IDs but the engine still rejects them.
  `core/tools/web/web-search.ts` already parses results and provides `recordSearch`. The capability
  switch, provider invocation and result delivery must work together.
- `api/compose/agents.ts` still injects `noSkills`. Complete existing `SkillsPort`, template snapshots,
  onboarding seeds, draft creation, duplication, deletion, live counters and previews. Keep the signed
  scope adapter in front of every output path. `storage` already owns archive inspection, jobs,
  backup/restore, grants redemption, blob files, refs, GC, cache clearing and the projection registry.
- `main/bridge-handlers.ts` returns null for `legacy.readUiSettings`. Reuse the boot import and
  renderer adapter, the bridge and existing session defenses. Never point a fixture at a real profile.
  Inspect `src/renderer/src/features` and L30 before replacing service calls. Preserve keyboard,
  accessibility, localized copy and all existing actions.

## 2. Coordinator freeze before wave 1

One writer owns contracts, build settings, packages, lockfile, migration registry, router, composition,
shared test infrastructure and the brief. Use a separate compiling commit per concern. Add interfaces
and `index.ts` factories in the L00 module layout, and typed `notImplemented(path)` handlers until
wired. An unimplemented path stays out of capabilities and `MOCK_IMPLEMENTED`. Release handlers,
advertisement and tests together. Use version 0.5.0, metadata `since: '0.5'` for new paths only.
Do not change old callers' required inputs or persisted event shapes.

### 2.1 RPC inventory

The following is the freeze proposal. **Q** reads, **C** writes. Inputs omit the optional command
idempotency key and outputs show the value inside `{ value, changeSeq }` for commands. Use strict
Zod inputs, bounded cursor pages, L01 scopes, typed errors, topic selectors and tests of both
principal branches. The owning §3 tables control limits, fields, defaults and errors. No new RPC
stream is needed. Existing feed and `jobs.watch` deliver invalidations and progress.

These two commands retain their existing version and `JobRef` result.

- C `storage.importAgents({ archiveId, agentIds, include? }) → { jobId }`, local-only, 1–1,000
  agent IDs, memory, knowledgeFiles and conversations default false. A review is required per agent.
- C `storage.recount({ agentId? }) → { jobId }`, remote-allowed. Missing ID means all agents.
  Refresh `agents.storage`, `agents.get` and storage statistics on publication.

#### Context and agents (L07, L10)

| Kind | Procedure              | Input                                                                                                                                                                       | Value                                                                             | Access         |
| ---- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | -------------- |
| Q    | `context.usage`        | `{ conversationId }`                                                                                                                                                        | `ContextUsage` (with §9 additions)                                                | remote-allowed |
| Q    | `context.compactions`  | `{ conversationId, cursor? }`                                                                                                                                               | page of `{ id, trigger, strategy, status, tokensBefore, tokensAfter, createdAt }` | remote-allowed |
| Q    | `context.summary`      | `{ compactionId }`                                                                                                                                                          | `{ markdown, coversFrom, coversTo }`                                              | remote-allowed |
| Q    | `context.inspect`      | `{ conversationId }`                                                                                                                                                        | sections in order with hash, category, tokens, cache segment                      | local-only     |
| C    | `context.compact`      | `{ conversationId, focus? ≤ 500 chars }`                                                                                                                                    | `{ compactionId, status: 'running' \| 'scheduled' }`                              | remote-allowed |
| Q    | `agents.storage`       | `{ id, recount?: boolean }`                                                                                                                                                 | `AgentStorage`                                                                    | remote-allowed |
| C    | `agents.export`        | `{ id, include: { memory: boolean = false, knowledgeFiles: boolean = false } }`                                                                                             | `{ path }` (folder written via main's save dialog)                                | local-only     |
| C    | `agents.importStage`   | `{ grant }`                                                                                                                                                                 | `ImportReview`                                                                    | local-only     |
| C    | `agents.importCommit`  | `{ importId, name, acceptSkills: string[], trustScripts: string[], acceptMemory: 'all'·'none'·string[], pinMemory: string[] }` (memory ids are the staged entries' indexes) | `Agent`                                                                           | local-only     |
| C    | `agents.importDiscard` | `{ importId }`                                                                                                                                                              | ok                                                                                | local-only     |

#### Memory (L11)

| Kind | Procedure                    | Input                                                                                                                                         | Value                                                                                                 | Access         |
| ---- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | -------------- |
| Q    | `memory.list`                | `{ agentId?, scope: 'agent'\|'workspace'\|'both' = 'both', kind?, query?, status?: 'active'\|'pending' = 'active', cursor?, limit≤100 = 50 }` | page of `MemoryEntry` (pinned first, then `updatedAt` desc; with `query`, FTS rank)                   | remote-allowed |
| Q    | `memory.get`                 | `{ id }`                                                                                                                                      | `MemoryEntry & { provenance, revisions }`                                                             | remote-allowed |
| Q    | `memory.counts`              | `{ agentId }`                                                                                                                                 | `Record<kind\|'all', number>` + `pinned`, `pending`                                                   | remote-allowed |
| Q    | `memory.embeddingStatus`     | `{}`                                                                                                                                          | `{ active: EmbeddingSpaceInfo \| null, building: { progress } \| null, mode: 'hybrid'\|'text-only' }` | remote-allowed |
| C    | `memory.create`              | `{ scope, agentId?, kind, title, content, pinned? }`                                                                                          | `MemoryEntry`                                                                                         | remote-allowed |
| C    | `memory.update`              | `{ id, patch: { title?, content?, kind?, pinned?, reviewed?: true } }` (`reviewed` sets `reviewed_at`, §5.5)                                  | `MemoryEntry`                                                                                         | remote-allowed |
| C    | `memory.delete`              | `{ ids: ID[] }` (≤ 200)                                                                                                                       | ok                                                                                                    | remote-allowed |
| C    | `memory.clear`               | `{ agentId, confirmName }`                                                                                                                    | `{ deleted }`                                                                                         | local-only     |
| C    | `memory.restoreRevision`     | `{ id, rev }`                                                                                                                                 | `MemoryEntry`                                                                                         | remote-allowed |
| C    | `memory.consolidateNow`      | `{ agentId }`                                                                                                                                 | `{ merged, removed }`                                                                                 | remote-allowed |
| C    | `memory.setEmbeddingModel`   | `{ kind: 'local' } \| { kind: 'provider', providerId, model, confirmEstimate?: boolean } \| { kind: 'none' }`                                 | `EmbeddingSpaceInfo` or `null` for none                                                               | local-only     |
| C    | `memory.acceptModelDownload` | `{}`                                                                                                                                          | `EmbeddingSpaceInfo`                                                                                  | local-only     |
| C    | `memory.resumeEmbedding`     | `{ confirmEstimate: true, expectedSpaceId?: ems }`                                                                                            | `EmbeddingSpaceInfo`                                                                                  | local-only     |
| C    | `memory.reviewImported`      | `{ ids: ID[] (≤ 200), action: 'accept'·'reject', pin?: ID[] }` (imported entries waiting in the review queue, §5.11)                          | `{ accepted, rejected }`                                                                              | local-only     |

#### Skills (L12)

| Kind | Procedure                    | Input                                                                        | Value                                                                                                                   | Access         |
| ---- | ---------------------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | -------------- |
| Q    | `skills.list`                | `{ scope?, agentId?, query?, cursor?, limit≤500 = 500 }`                     | page of `Skill` (current version)                                                                                       | remote-allowed |
| Q    | `skills.get`                 | `{ id, version?, approvalId? }`                                              | `Skill & { version, versions: { version, author, createdAt, note }[], scriptsTrusted, required: RequiredToolStatus[] }` | remote-allowed |
| Q    | `skills.file`                | `{ id, path, version?, approvalId? }`                                        | `{ text } \| { blobUrl }` (text ≤ 256 KB)                                                                               | remote-allowed |
| Q    | `skills.effective`           | `{ agentId }`                                                                | `{ skill: Skill, available: boolean, missingTools: ID[] }[]`                                                            | remote-allowed |
| Q    | `skills.usage`               | `{ id }`                                                                     | `{ agentIds: ID[] }` (agents that load it)                                                                              | remote-allowed |
| C    | `skills.create`              | `{ form: SkillForm, files?: UploadRef[] }`                                   | `Skill`                                                                                                                 | remote-allowed |
| C    | `skills.update`              | `{ id, baseVersion, form, files? }`                                          | `Skill` (new version)                                                                                                   | remote-allowed |
| C    | `skills.restoreVersion`      | `{ id, version }`                                                            | `Skill` (new version copying it)                                                                                        | remote-allowed |
| C    | `skills.move`                | `{ id, placement: { scope: 'global' } \| { scope: 'agent', agentId } }`      | `Skill`                                                                                                                 | remote-allowed |
| C    | `skills.copy`                | `{ id, placement, title, suffix }`                                           | `Skill`                                                                                                                 | remote-allowed |
| C    | `skills.duplicate`           | `{ id }`                                                                     | `Skill`                                                                                                                 | remote-allowed |
| C    | `skills.delete`              | `{ id }`                                                                     | ok                                                                                                                      | remote-allowed |
| C    | `skills.restore`             | `{ id }`                                                                     | ok                                                                                                                      | remote-allowed |
| C    | `skills.setEnabled`          | `{ agentId, skillId, enabled }`                                              | ok                                                                                                                      | remote-allowed |
| C    | `skills.trustScripts`        | `{ id, version }`                                                            | `Skill`                                                                                                                 | local-only     |
| C    | `skills.export`              | `{ ids: ID[] }` (≤ 50)                                                       | `{ path }` (zip written via main's save dialog)                                                                         | local-only     |
| C    | `skills.importStage`         | `{ grant }`                                                                  | `SkillImportReview`                                                                                                     | local-only     |
| C    | `skills.importCommit`        | `{ importId, picks: { name, placement, rename?, trustScripts: boolean }[] }` | `Skill[]`                                                                                                               | local-only     |
| C    | `skills.resolveExternalEdit` | `{ skillId, root, accept: boolean }`                                         | `Skill`                                                                                                                 | local-only     |

#### Knowledge (L13)

| Kind | Procedure                     | Input                                                                                                   | Value                                                                                                                                        | Access                                                                                                                              |
| ---- | ----------------------------- | ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Q    | `knowledge.list`              | `{ agentId }`                                                                                           | `KnowledgeItem[]` (≤ 200, `addedAt` order)                                                                                                   | remote-allowed                                                                                                                      |
| Q    | `knowledge.get`               | `{ id }`                                                                                                | `KnowledgeItem & { docs: page, warnings, skipped, lastSyncedAt, nextSyncAt }`                                                                | remote-allowed                                                                                                                      |
| Q    | `knowledge.docs`              | `{ id, cursor?, limit≤200 }`                                                                            | page of `{ title, externalId, status, skipReason, sizeBytes }`                                                                               | remote-allowed                                                                                                                      |
| Q    | `knowledge.sourceBrowse`      | `{ brand, accountId, parentId? }`                                                                       | `{ entries: { externalId, name, kind: 'folder'\|'page'\|'repo'\|'file'\|'site'\|'drive', itemCount? }[] }`                                   | local-only                                                                                                                          |
| Q    | `knowledge.sources`           | `{}`                                                                                                    | `{ brand, mode: 'native'\|'mcp'\|'api', connected: boolean, accountIds, needs?: 'connect'\|'api-credential'\|'byo-app'\|'admin-consent' }[]` | remote-allowed                                                                                                                      |
| Q    | `knowledge.chunk`             | `{ itemId, chunk: number }`                                                                             | `{ title, headingPath, text, url? }` (for citation preview)                                                                                  | remote-allowed                                                                                                                      |
| C    | `knowledge.addFiles`          | `{ agentId, uploads: UploadRef[], readImages?, ocrModelId?, transcribeMedia? }` (L14)                   | `{ items: KnowledgeItem[], skipped: { uploadId, code, existingId? }[] }`                                                                     | `accessFor` allows remote requests except for a model choice or enabled transcription, which require the local desktop (R481, R546) |
| C    | `knowledge.addLink`           | `{ agentId, url }`                                                                                      | `KnowledgeItem`                                                                                                                              | remote-allowed                                                                                                                      |
| C    | `knowledge.addFolder`         | `{ agentId, grant, include?: string[] }`                                                                | `KnowledgeItem`                                                                                                                              | local-only                                                                                                                          |
| C    | `knowledge.addRepo`           | `{ agentId, source: { grant } \| { url, accountId? }, ref? }` (`grant` as for `addFolder`)              | `KnowledgeItem`                                                                                                                              | `accessFor` (L01 §3.2): local-only for `grant`; remote-with-approval for `url`                                                      |
| C    | `knowledge.connect`           | `{ agentId, brand, accountId, selection: { externalId, name }[] }`                                      | `KnowledgeItem`                                                                                                                              | remote-with-approval                                                                                                                |
| C    | `knowledge.updateSelection`   | `{ id, selection }`                                                                                     | `KnowledgeItem`                                                                                                                              | remote-with-approval                                                                                                                |
| C    | `knowledge.retry`             | `{ id }`                                                                                                | `KnowledgeItem`                                                                                                                              | remote-allowed                                                                                                                      |
| C    | `knowledge.syncNow`           | `{ id }`                                                                                                | `KnowledgeItem`                                                                                                                              | remote-allowed                                                                                                                      |
| C    | `knowledge.remove`            | `{ ids: ID[] }`                                                                                         | ok                                                                                                                                           | remote-allowed                                                                                                                      |
| C    | `knowledge.setUntrusted`      | `{ id, untrusted: boolean }`                                                                            | `KnowledgeItem`                                                                                                                              | `accessFor` (L01 §3.2): remote-allowed to turn on; local-only to turn off                                                           |
| C    | `knowledge.resume`            | `{ id, confirmEstimate: true, estimateId? }`                                                            | `KnowledgeItem`                                                                                                                              | local-only                                                                                                                          |
| C    | `knowledge.setMediaReading`   | `{ id, readImages?, ocrModelId?, transcribeMedia?, reread?: true }` (re-ingests the affected documents) | `KnowledgeItem`                                                                                                                              | `accessFor`: local-only for a model choice, enabled transcription or explicit reread, else remote-allowed                           |
| C    | `knowledge.acceptOcrDownload` | `{}`: consent to download the local OCR language data (§5.2.1)                                          | ok                                                                                                                                           | local-only                                                                                                                          |
| C    | `knowledge.setHostCopy`       | `{ id, enabled }`                                                                                       | `KnowledgeItem`                                                                                                                              | local-only                                                                                                                          |

#### Uploads, blobs, voice and artifacts (L14)

| Kind | Procedure                  | Input                                                                                  | Value                                                                                                                       | Access         |
| ---- | -------------------------- | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | -------------- |
| C    | `uploads.fromPaths`        | `{ grants: PathGrant[] }` (tokens issued by main for files the user picked or dropped) | `UploadRef[]`                                                                                                               | local-only     |
| C    | `uploads.begin`            | `{ name, size, sha256? }`                                                              | `{ uploadId, chunkBytes: 1 048 576 }`                                                                                       | remote-allowed |
| C    | `uploads.append`           | `{ uploadId, offset, bytes }`                                                          | `{ received }`                                                                                                              | remote-allowed |
| C    | `uploads.commit`           | `{ uploadId, sha256 }`                                                                 | `UploadRef`                                                                                                                 | remote-allowed |
| C    | `uploads.cancel`           | `{ uploadId }`                                                                         | ok                                                                                                                          | remote-allowed |
| Q    | `blobs.url`                | `{ blobId, derivative?: 'display-image'\|'thumbnail' }`                                | `{ url }`                                                                                                                   | remote-allowed |
| Q    | `blobs.read`               | `{ blobId, derivative?: 'display-image'\|'thumbnail', offset, length ≤ 262 144 }`      | `{ bytes, totalBytes, mime }`                                                                                               | remote-allowed |
| Q    | `voice.capabilities`       | `{ agentId? }`                                                                         | `{ dictation: boolean, speech: boolean, via?: { providerId, model }, needs?: ('transcription-model' \| 'speech-model')[] }` | remote-allowed |
| C    | `voice.transcribe`         | `{ upload: UploadRef, agentId?, language? }`                                           | `{ text, durationMs }`                                                                                                      | remote-allowed |
| C    | `voice.speak`              | `{ messageId, blockIndex?, voice? }`                                                   | `{ audioBlock }` (appended to the message)                                                                                  | remote-allowed |
| Q    | `artifacts.list`           | `{ agentId, type?, query?, sort?: ArtifactSort, cursor?, limit≤200 = 100 }`            | page of `Artifact` (`state = 'present'`)                                                                                    | remote-allowed |
| Q    | `artifacts.get`            | `{ id }`                                                                               | `Artifact & { versions }`                                                                                                   | remote-allowed |
| Q    | `artifacts.content`        | `{ id, version?, purpose: 'thumbnail'\|'viewer' }`                                     | `ArtifactContent \| null`                                                                                                   | remote-allowed |
| Q    | `artifacts.frameUrl`       | `{ id, version? }` (type `page`)                                                       | `{ url }` (`koda-artifact://<token>/<entry>`, 10 min)                                                                       | local-only     |
| C    | `artifacts.open`           | `{ id }`                                                                               | ok                                                                                                                          | local-only     |
| C    | `artifacts.reveal`         | `{ id }`                                                                               | ok                                                                                                                          | local-only     |
| C    | `artifacts.download`       | `{ id, version? }`                                                                     | desktop: `{ path }` via save dialog; remote: `{ blobId, name, sizeBytes }`, read with `blobs.read`                          | remote-allowed |
| C    | `artifacts.rename`         | `{ id, title }`                                                                        | `Artifact`                                                                                                                  | remote-allowed |
| C    | `artifacts.delete`         | `{ ids: ID[] }` (≤ 500)                                                                | `{ freedBytes }`                                                                                                            | remote-allowed |
| C    | `artifacts.restore`        | `{ ids: ID[] }`                                                                        | `Artifact[]`                                                                                                                | remote-allowed |
| C    | `artifacts.restoreVersion` | `{ id, version }`                                                                      | `Artifact`                                                                                                                  | remote-allowed |
| C    | `artifacts.track`          | `{ agentId, path }` (a file the automatic rules skip, §5.6)                            | `Artifact`                                                                                                                  | remote-allowed |
| C    | `artifacts.rescan`         | `{ agentId }`                                                                          | `{ added, changed, missing }`                                                                                               | remote-allowed |

#### Frames (L03)

| Kind | Procedure         | Input                                                                | Value                           | Access     |
| ---- | ----------------- | -------------------------------------------------------------------- | ------------------------------- | ---------- |
| C    | `frames.register` | `{ kind: 'artifact'\|'mcp-app', artifactVersionId? , mcpResource? }` | `{ url: 'koda-frame://<id>/' }` | local-only |

#### Profile and selection

| Kind | Procedure              | Input                                                 | Value                                                        | Access     |
| ---- | ---------------------- | ----------------------------------------------------- | ------------------------------------------------------------ | ---------- |
| C    | `profile.setAvatar`    | `{ uploadId }`                                        | `User` (L26)                                                 | local-only |
| C    | `app.pickGrants`       | `{ kind: 'file' \| 'directory', multiple?: boolean }` | `{ grants: PathGrant[] }`, empty on cancel                   | local-only |
| Q    | `agents.importReviews` | `{ jobId?, cursor?, limit? }`                         | page of `ImportReview` for this client, staged and unexpired | local-only |

Total **90 additions** (28 queries and 62 commands). 216 + 90 = 306 test paths, 303 production assuming unchanged test hooks.
`app.chooseFolder` sets preferences and cannot supply a grant. Restrict multi-selection to files.
`jobs.watch` is remote-allowed and must never stream the contents of a private import. Index the
review query by authenticated client and job. Return a bounded page ordered by creation time and ID.
Detailed file review must still show the full source within L01's transport limits. Exercise large
reviews and page the source separately if required before signing off the freeze.

### 2.2 Entities, policy and transport

- Reuse L00 IDs, including stable built-in skill names, hash-based blob IDs, UTC instants,
  `PathGrantSchema`, `page`, `commandInput` and `commandResult`. Register every §3 error in the
  catalogue with retryability, safe params and en/pt-BR strings. Keep grant material, upload chunks,
  imported content, sensitive previews and signed URLs out of traces and durable idempotency replies.
  Validate critical operations again on commit. Check input-sensitive access on retry too.
- Extend `ContextUsage` additively with usedTokens, source, managedBy, canCompact, pendingCompaction,
  dropped and lastCompaction (L07 §9). Distinguish missing, zero and estimated. Add notice, summary
  and cursor DTOs. Retain existing `conversations.update`, `conversations.switchModel`,
  `chat.slashCommands`, `sessions.clear`, `messages.list/search` and `agents.live`.
- Freeze L10 import, storage, form/preview and template file shapes. L11 adds scope, status,
  provenance, import source, taint, reviewedAt, revision history, download and paused estimates.
  A text-only selection has no space ID. L12 adds version, scriptsTrusted, available, missingTools,
  source-text review and binary size/hash. L13 adds needs, skipped, taintedFiles, media, host copy,
  selection and connector status. Validate stored data as well as input. Explicitly handle
  `knowledge.addRepo`, `setUntrusted` and `setMediaReading` with tightening `accessFor`.
  R546 adds an optional local reread. Equivalent patches leave any paid decision intact.
  Selecting one reader again cannot force a paid pass through the other.
- Include `uploadId: upl_…` in every L14 `UploadRef` alongside blobId, name, MIME, size, dimensions,
  duration, page count and flags. Bind it to a committed upload. Derive all metadata on the server.
  Finish attachment URLs, audio/waveform, artifact, memory and sources blocks, currentVersion,
  image src, page blob/omissions and voice needs. Reuse optional `User.avatarUrl` and clearAvatar.
  Add artifact hits, `snippet?: string` (plain text) and `snippetRanges?: [number,number][]` to
  `SearchHit`. Title ranges stay independent. Preserve conversation grouping and message deep links.
- Main → Core via HostBridge: `paths.grant({ paths }) → { tokens }` using the authenticated window,
  `frames.resolve({ id })`, `artifacts.resolveFrame({ token, path })` with bounded MIME, body and
  policy metadata. Extend existing `blobs.resolve` checks. Core → main: `os.openPath({ path })` for
  safe file types and a typed trash operation for OS trash. Reuse pickFiles, pickFolder, pickSave,
  showItemInFolder and confirm. No shell, raw-path grant RPC, new public IPC or main DB access.
- Use existing `conversation:<id>`, `memory:agent:<id>`, `memory:workspace`, `skills`,
  `knowledge:<agentId>`, `artifacts:<agentId>`, agent, profile and settings topics. Cap context
  refetches and knowledge progress to once per 500 ms per entity. Separate session events
  `context.compacted`, `context.compaction_failed`, `context.cleared`, `turn.context` from
  domain events. Wire `context.near_limit` once per session on crossing 95% as specified by L07, `context.compacted`, `agent.storage_status_changed`, `sync_job.changed` and
  the L11–14 §3.5 event sets with L18 §2.6 persistence flags. Include embedding progress, pause and
  activation, external skill edits, indexing failure, artifact removal and GC. Test delivery to
  durable activity, search, inbox and feed consumers after restart, including deletion.
- Preserve existing `memory.embeddingDownloadAccepted` and `memory.consolidation` settings. Persist
  explicit decline separately from never asked, and independent local OCR consent. Drive consent
  and reindex progress from Core state. Unknown price stays unknown. Use actual ledger purposes
  already supported in the M2 migration and fee data in `tool_fees_json`.

### 2.3 SQL and lifecycle

Proposed UTC timestamp sequence follows `20261221001300`. Coordinator registers new migrations
only. Mirror owning §2 types, nullability, CHECKs, indexes, cascade edges and projection ownership.
Use STRICT for base tables, JSON checks and integers for flags. FTS5 and vec0 are virtual tables.

| ID and owner                         | Tables and required invariants                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 20261222000000 storage and agents    | `agent_storage_usage` (agent PK, artifacts, memory, knowledge and cache bytes, status, recounted_at), `agent_imports` (imp ID, staging, manifest, review, state, client_id, nullable job_id, timestamps, one-hour expiry). Index private review cursor.                                                                                          |
| 20261222000100 uploads and artifacts | `blob_derivatives` keyed by source/kind/params, `uploads_pending` with owner, offset, expected hash, nullable committed blob and expiry, `message_attachments` keyed by message/ordinal, `artifacts` with unique present path and agent/state/time, identity and hash indexes, `artifact_versions` keyed by artifact/version with nullable copy. |
| 20261222000200 memory                | `embedding_spaces` partial uniqueness for one active and one building, `memories` with stable integer seq, scoped FK and active/pending normalized uniqueness plus all-status index, `memory_revisions`, `memories_fts` external content and triggers.                                                                                           |
| 20261222000300 skills                | `skills`, `skill_versions`, `agent_disabled_skills`, `skill_materializations` keyed by real root and skill, `skills_fts` over current searchable fields. Serialize cross-scope name validation with the write.                                                                                                                                   |
| 20261222000400 sync and knowledge    | L22 `sync_jobs`, `knowledge_items` by agent and due time, `knowledge_docs` unique item/external ID plus taint index, `knowledge_chunks` by document/ordinal and hash, `knowledge_chunks_fts` with triggers, `embedding_cache` by space/hash. Use existing durable jobs and dedup keys.                                                           |
| 20261222000500 context               | `compactions` by session/time, partial unique applied session/boundary, copied-from metadata independent of source lifetime, `context_prunes` keyed by session/kind/ref. Preserve existing `sessions.compaction_boundary_seq`, snapshots, sent results, estimates and calibration.                                                               |
| 20261222000600 skill history         | Template provenance, deferred skill changes and external edits. See [ADR 0031](../adr/0031-skill-history.md).                                                                                                                                                                                                                                    |
| 20261222000700 artifact origins      | Authenticating a former location requires the registered root, canonical key and proof. Keep remote version and mirror fields separate. No older row acquires authority on upgrade (R292).                                                                                                                                                       |
| 20261222000800 untracked files       | Store a path digest and file fingerprint for each evicted item. A changed file can reenter tracking (R306).                                                                                                                                                                                                                                      |
| 20261222000900 tool images           | Bind each image to its exact step and ordinal. Retain shared data until the last reference is gone ([ADR 0041](../adr/0041-tool-images.md), R428).                                                                                                                                                                                               |

Create `vec_memory_<ems>` and `vec_chunks_<ems>` only when the validated space exists and the
verified extension loads. Validate the identifier and dimension before generating SQL. Partition
memory by agent or workspace and chunks by agent. Never load an extension from user data.
Check the archive schema hash against a trusted static schema with recognized dynamic vector
objects handled explicitly. Prove backup and restore with and without the extension. Refuse foreign
schema objects. Rebuild derived indexes when appropriate. Do not treat a cache miss as data loss.

Reuse `blobs`, `blob_refs`, `jobs`, `agent_template_skills` and the existing sessions and usage
tables. Register all owners with reconciliation and garbage collection. On replace, sanitize
covered rows, drop unsafe staging and transient sync state, reset materialized paths and rebuild
projections. Keep Replace distinct from Add agents. Test fresh DB, upgrade from M3 with data, second
run no-op, fault rollback, FK/check failures, missing vec, re-open and schema-hash validation.
No applied migration edits. No real user data.

### 2.4 Dependencies and module contracts

Before installation record pinned versions, license evidence, supported binaries, minimum Node and
Electron ABI, download sizes, worker entry points and packaged asset paths. Check the lockfile for
equivalents first. Adopt ADR 0005 for Tesseract WASM and English/Portuguese trained data. Evaluate
`sqlite-vec`, `@huggingface/transformers` with the pinned multilingual E5 int8 assets, `sharp`,
`unpdf`, an Office parser, Defuddle with a non-network DOM and existing Turndown, safe frontmatter
parsing, bounded Snappy decoding and CRC32C. Reuse archive readers and writers. Verify git source
support and PDF page rendering before committing the parser set. Keep native and worker dependencies
out of the renderer bundle. Record structural choices, alternatives, test evidence and consequences
in ADRs and the verification log. A package manifest alone proves neither a worker boot nor speed.

Freeze these boundaries in `ports.ts` and export only via each module's `index.ts`.

| Producer            | Consumers and transaction contract                                                                                                                                                                                                                                    |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| storage             | Agent accounting exposes assertQuota, reservation/release, applyDelta(tx), projection rebuild and recount jobs. Blobs expose stream put/get and addRef/removeRef(tx). Archive validation is shared by skills, agents and ingestion with per-format limits.            |
| uploads             | Verify/prepare outside transactions, claim(tx, principal, uploadId, owner) once, read authorized bytes, adapt for model, derive image/text/audio, serve voice and enforce attachment visibility. Engine, settings, knowledge, skills and tools depend on these ports. |
| memory              | Shared embedding worker, space revisions, query vectors, cache, fusion and OCR host for knowledge. Context receives authorized pins and recall, approvals resolve writes, agent import and deletion use transactional ports.                                          |
| skills              | Implement existing agent SkillsPort, index/load/search, versioned files, import review, template snapshot, materialization leases and mutation approval.                                                                                                              |
| knowledge           | Prepare sources, bind new agent items in transaction, enqueue ingestion, retrieve and collect run citations, handle removal and freshness. Expose injected integration, git, status and host adapters.                                                                |
| artifacts           | Register authorized write results and scans, resolve frame snapshots, serve safe previews, expose search document and quota changes.                                                                                                                                  |
| engine and context  | `Conversations.importHistory(tx, { agentId, conversation, sessions, messages })` is internal only. Expose attachment/ref lifecycle, history ranges, queue boundary, usage snapshots, fork/rewind copy and pre-switch compaction.                                      |
| providers and tools | Supply profile-driven search, summarization, embeddings, vision and audio through model policy, cost and budget gates. Reuse native tool registry, guardrails, approvals and redaction. No bypass path from a feature module.                                         |

Construct in `core/api/compose/` after kernel, migration, vault and policy. Create storage and
worker adapters first, then upload, memory, skills, knowledge, artifacts, agent and history ports.
Use late-bound closures for cyclic consumers and start background work only once all are bound.
Register tools before context assembly and runner startup. Subscribe projections before recovery.
Stop accepting work, cancel or drain workers and watchers, release references and close DB last.
Test boot, restart and shutdown with work in flight through the production composition root.

## 3. Packages, sequencing and acceptance

Run each wave on the last green integration commit with at most three implementers plus the
coordinator. Each owns its folder, neighboring tests and assigned L-doc sections. The coordinator
alone applies requested edits to shared files including cross-cutting spec tables. Never let two
branches own the same files in a wave. Every package supplies named AC tests, failure cases,
composition test inputs, a list of actual verification results and remaining integration needs.
The coordinator proves behavior through real factories, not just substituted port tests.

### 3.1 Missing identifier ledger

One primary owner per baseline gap. Ranges are inclusive. This is the inventory for test titles,
not a license to skip other criteria affected by these changes.

| Owner               | Primary identifiers                                    | Count |
| ------------------- | ------------------------------------------------------ | ----: |
| D accounting        | L02 AC 16, L10 AC 14–16                                |     4 |
| E embeddings        | L02 AC 18, L11 AC 9, 14, 20–22, 35, L26 AC 19          |     8 |
| U uploads           | L14 AC 1–9, 17, 27, 29, 36, L26 AC 26                  |    14 |
| M memory            | L11 AC 1–8, 10–13, 15–19, 23–34, 36, L09 AC 21, 50, 63 |    33 |
| S skills            | L12 AC 1–26                                            |    26 |
| A artifacts         | L02 AC 29, 37, L14 AC 10–13, 16, 18–25, 28, 30–34      |    21 |
| K knowledge         | L13 AC 1–31, L09 AC 74                                 |    32 |
| I import            | L02 AC 28, L06 AC 61, L09 AC 58, L10 AC 18–20, 28, 32  |     8 |
| F frames and grants | L03 AC 15, 35, 55, 57, L14 AC 14–15, 26, 35            |     8 |
| X context           | L07 AC 8, 10–24, 27–30, 32–37, 39–40                   |    28 |
| T tools             | L08 AC 27, 34–35                                       |     3 |
| P preferences       | L30 AC 32                                              |     1 |
| Total               | 13 documents                                           |   186 |

### 3.2 Wave 1 — D, E, U

**D · Storage and quotas** owns `core/storage` accounting, archive utilities and job registration.
Implement L02 §5.12 and L10 §5.7. Account for current and untracked output files, version blobs,
bridge attachments through conversation deletion, per-agent uploaded knowledge, chunk text, memory
and revision UTF-8 bytes, vectors and agent cache. Reserve against concurrent writes before I/O,
commit deltas with owners, release on error and repair drift by worker recount. Recount daily, on
stale boot and explicit requests. Recheck writes racing recount. Test one status event per crossing,
lowered limits, no partial writes, cache eviction to 80% of its share and clearing with active
paths held open. Memory remains bounded by L11. Preserve the distinction between file tool
preflight `guardrail.storage_full` and storage reservation `storage.quota_exceeded`. A tool error
must allow the run to continue. Supply deterministic bridge and active-file fixtures.

**E · Shared retrieval and models** owns `core/memory` embedding and retrieval files, model manifest
and embedder worker. Use L11 §5.6/§5.9, L13 §5.2.1 and ADR 0005. No pre-consent request, including
metadata or worker defaults. Verify pinned revisions, hashes, lengths and redirects. Clean partial
downloads. Keep a verified local cache, disable implicit network, expose progress and errors.
Support local E5, explicitly selected provider and none. Build both indexes while serving the old
space. Swap together after catch-up, retire for 24 h and test interrupted builds, concurrent deletion,
pause/resume, restores, extension absence and zero-vector or dimension failures. Charge provider
embedding, estimate over one million tokens before building, check budget per batch. Return FTS-only
when no usable space exists.

Implement a single ranked retrieval port. Filter by admissible scope **before** ranking. Quote OR
terms after short-token and English/Portuguese stop-word removal. Fuse BM25 and cosine top 50
lists using reciprocal ranks with k=60. Apply model floors (E5 0.35 and 0.5 vector-only). Auto
recall requires both lists or a high vector-only match. Explicit search returns fused results
without that admission step. Text-only admits FTS hits. Test with fixed vectors, cross-language
pairs, no terms, ties, another agent and a reference implementation. Run OCR in the same worker
with bounded resources and yield to interactive recall.

**U · Uploads, attachments, voice and avatar** owns `core/uploads`, common media conversion and
the profile adapter in `core/settings`. Stream grants and remote chunks, check offsets, hashes,
MIME by bytes, extension mismatch, quotas, TTL, owner and concurrent claim. Expire incomplete
uploads after 1 h, committed unused refs after 24 h. Ten files, 100 MB each, 200 MB aggregate,
50 megapixels per image, 20 pending uploads per principal and audio limits per L14 §5.3. Atomically transfer refs on send or save. Reconcile
live refs and reject stale or unauthorized derivatives. Test duplicate bytes, deleted conversations,
abort, replay and forged identifiers.

Apply L14 §5.4 per destination model and on model change. Include EXIF-stripped image variants,
native PDF or extracted fallback, text placeholders, model-compatible audio and read-back by
message/ordinal. Enforce the no-crossing rule on transcription. Exercise speech, dictation,
language choice, unavailable capabilities, ledger charges, durations and 64 waveform peaks with
fake audio. Re-encode the avatar as a bounded square PNG, release the replaced ref. Implement
inbound and outbound bridge attachment policy against the injected bridge now.

### 3.3 Wave 2 — M, S, A

**M · Memory lifecycle** extends E in `core/memory`. Implement L11 §§4–7 including normalized
hashing, 0.92 near-duplicate behavior, seven-day rejected suppression, provenance, active/pending
visibility, limits, revision restore, consolidation and deletion. A reviewed proposal cannot overwrite
a different existing entry through the near-duplicate path. Recheck pin and write limits when an
approval resolves. Test stale approvals, secret refusal, one-time deferred replay and snapshots.
Consolidate eligible untainted agent entries only, using a permitted model and recorded purpose.
Disabling memory excludes pin and recall. Cap pins at 2,000 agent and 1,000 workspace tokens, recall
at five entries and 1,000 tokens. Enforce external policy inside the provider. Test forgotten cards,
workspace isolation, imported queue and deletion of every revision, index entry and vector.

**S · Skills** owns `core/skills` and bundled skill resources. Parse and round-trip SKILL.md safely,
including unknown frontmatter. Enforce cross-scope names, availability, own-first indexing, deferred
discovery, disabled library skills, immutable built-ins, optimistic versions, copy/move and Undo.
Keep version one while pruning to 100 versions and release refs. Trust belongs to reviewed bytes.
An agent edit clears trust, and a copy cannot elevate it. Stage grant-based archives, show raw text
and binary hashes before trust. Test read-only manifests, 10 writes/run and 50/agent/day, external,
exposed and global asks. Materialize only safe files under the correct root. Use ref-counted leases,
defend against same-name collisions, quarantine external changes and preserve them for review.
Exercise concurrent fake CLI sessions, failure cleanup, host deferral and replay. A mutable checkout
must never be able to modify a content-addressed blob in place.

**A · Artifact lifecycle and search** owns `core/artifacts` except F's later frame files, and
`core/search`. Register tool output, re-scan CLI changes and watch verified output roots. Honor ignores,
instruction quarantine and external subtrees. Rewatch on folder change. Debounce 500 ms, fall back
to 10-minute scans on watcher failure and expose degraded freshness. Track moves by identity/hash
and handle missing or unrelated replacements. Enforce 5,000 tracked files without deleting disk
files. Version metadata survives the 50 MB copy limit. Bound to 20 versions and 500 MB per artifact,
one external version per 60 s. Release the last pruned version ref immediately under L02 AC 37.
Exercise all nine types, cache invalidation, open versus reveal, rename, download, conflicting
restore, OS trash and headless 30-day trash with wipe. Consume durable artifact events to index,
refresh and remove hits. Supply plain 120-character message snippets around the match, tested with
Unicode, title ranges and message deep links.

### 3.4 Wave 3 — K, I, F

**K · Knowledge** owns `core/knowledge`, ingest worker, status adapter and source ports. Cover all
L13 sources, including guarded links, safe local folders, restricted HTTPS git, connector browse,
selection and reconnect states. Exercise native and MCP adapters against deterministic fake accounts.
Use per-item durable job deduplication, five attempts, progress, cancellation, restart and removal.
Report into `sync_jobs`. Refresh eligible sources every 24 h plus seeded jitter. After boot wait two
minutes and drain at most four at a time. Skip unchanged conversions on metadata/hash/304 but
recheck file taint at freshness checks. Preserve the last good index until a replacement is ready.

Convert bounded inputs to Markdown and structure-aware 400–800 token chunks. Handle archives,
PDF text layers, off/local/model OCR and segmented transcription. Apply the 200-page provider OCR
confirmation and one-million uncached embedding token guard, check budget for each batch and
resume without charging twice. Cache by space/hash, reuse on duplicate and prune unused cache.
Scope retrieval to this agent. Merge adjacent hits, cap two chunks per document, inject at most
six chunks/4,000 tokens from a 512-token query. Freeze run-local refs and emit one ranked block
of up to eight distinct documents, restricted to cited refs when present. Exercise link redirects,
revoked accounts, stale marks, external opt-in, partial duplicate files, host copy and cascade.

**I · Agent transfer and history** owns `core/agents`, storage Add agents adapter and
`core/engine` history import files. Reuse inspected archive handles, schema checks and expiry.
Separate direct agent package review from the internal archive call. Reject traversal, collisions,
links, bombs and invalid versions before publishing anything. Review all source and requested
authority. Discard expired staging and release refs on failure. Export only permitted fields,
with optional memory and knowledge files. Import new IDs, fresh covered defaults, no credentials,
no grants, paused routines, explicit script review, unpinned tainted memory awaiting acceptance,
forced knowledge taint and no automatic folder binding. Exercise templates, creation, duplication,
activity feed and deletion alongside the imported equivalents.

Map session and message IDs before replay, preserve ordinals and reply edges, create archived
read-only history without live runs or inherited authority. Test two sessions, unsupported blocks,
broken references, rollback, search and a tainted fork. Keep unrelated agents and the current
workspace intact. Test routine round-trip through the paused producer interface and retain its
inert definition for M7 adoption. Test `fromArchive` as an internal call and reject it on RPC.

**F · Frame isolation and grants** owns `core/artifacts` frame files, `main`, `preload` and the
shared renderer frame component. Implement L03 §§5.8–5.10 and L14 §5.9 including device srcdoc.
Bind grants to the issuing window and checked path, single use within ten minutes. Reuse the
existing session and request listener. Capture an immutable, bounded sibling snapshot at mint,
excluding external conversation files from an output-root page. Block traversal, path swaps,
expired tokens, foreign frame access and later navigations. Enforce identical policy and first
bootstrap in protocol and srcdoc. Exercise active HTML, DNS and WebRTC with the packet observer
in §5. Include an MCP resource fixture with its own connect list and an independent artifact frame.

### 3.5 Wave 4 — X, T, P

**X · Context and compaction** owns `core/context` and engine history, session switch, rewind,
queue and runner boundary files. Extend the existing snapshots and frozen turn event. Supply
ordered hashes to local inspection, account every category and deferred tool/skill, and preserve
provider versus estimate provenance. Keep a missing runtime reading unknown with no categories.
Retain only replayable provider-compatible reasoning under L07's history rules. No raw vendor
payload in a view, log or notice. Exercise L28 S7 in a real headless session.

1. Serialize per session. Check projected input before each native model step and never during an
   outstanding tool call. Honor off, auto and fixed thresholds, pending after a run and manual
   focus. Drain scheduled work before the next run even if the current run parks or ends. Reject
   duplicate work, empty ranges and killed calls. Recover abandoned attempts after restart.
2. Aim for threshold minus 10% of the window. Use native compaction only under a verified profile,
   bind its item to the provider and translate before switching. Persist exact prune decisions
   for results and attachments older than three runs and over 1,000 tokens, plus old reasoning.
   Keep names, readable refs and intact tool/result pairs. Pruning changes only model input.
3. Summarize the previous effective summary plus the newly covered range, leaving a whole-turn
   tail per L07 §5.5. No tools, lowest supported effort, session model, 120 s timeout, ledger
   purpose `compaction`. Validate six headings in order plus Focus only on request. Target 8%
   clamped to 1,000–8,000 tokens. Preserve taint from either input. On a smaller window use the
   previous model before commit, then the new one by map-reduce if necessary. Fail the switch
   atomically if neither succeeds.
4. After two failures emit the failure event and truncate whole turns only. Re-inject open
   requests, plan, linked task and first user message. Successful summaries also restore loaded
   skills and edited paths. Enforce the 10,000-token cap, drop lowest priority first, shorten
   the tail and fail clearly if still impossible. Overflow multiplies calibration by 1.25 within
   bounds, retries once at 60%, then fails. Prove termination.
5. Test repeated summaries, immutable transcript, deleted source of a fork, rewind across the
   boundary, independent blob refs, handoff and inherited taint. Exercise CLI catch-up and
   unsupported compact with a fake runtime, external sources and isolation with real M4 data.

**T · Tool pipeline and search** owns `core/tools`, guardrail fact adapters, provider profiles,
catalogue capability mapping and the native runtime stream decoder. X owns the driver. Coordinate
a typed provider-result callback between them. Implement L08 schemas and result blocks for
`remember`, `memory_search`, `forget_memory`, `skill_search`, `load_skill`, `read_skill_file`,
`create_skill`, `revise_skill`, `knowledge_search`, `read_attachment` and `create_artifact`.
Route all through real policy and approval dispatch. Exercise the invalid routine webhook variant
in AC 34 against its schema and hand the actual producer to M7. Register artifacts on qualifying
writes, attach media via the same visibility port, extract supported binaries in `read_file`
and restore PDF and article conversion in guarded `web_fetch` without losing egress checks.

Enable `web_search` only on demonstrated profile capability. Validate calls and vendor-executed
parts using the installed SDK adapter, enforce policy before enabling it and pair results with
their originating call. Record exact normalized URLs, audit, taint and charge any known fee once
with the model step. Never turn a fee with no source into a price. Exercise real fake-server
streaming, malformed parts, duplicate delivery, spoofed tool names, unsupported profiles, kill,
cancellation and forbidden origins. Inspect the next model request and persisted facts. Do not
infer that Koda controlled a provider's internal network operations.

**P · Previous UI settings** owns the main read-only worker, `legacy.readUiSettings` handler and
Electron fixture. Coordinator guards the call in `compose/settings.ts` using the existing
`settings.legacyImportedAt` and safe-mode policy before any read. Read only synthetic Local Storage
fixtures in tests, covering file and localhost dev origins and only `koda.preferences` and
`koda.settings`. Bound all inputs, decompression, record counts and time. Honor metadata, sequence,
fragmentation, checksums and tombstones across tables and logs. A corrupt latest record must
never resurrect an older setting. Prevent symlink escapes, writes, lock creation, network and
unrelated key disclosure. Exercise missing data, invalid encoding, truncation and a real first
boot with no renderer reads. Compare original files byte for byte and boot again. Verify light
theme at device scope and a wider permission in review only.

### 3.6 Wave 5 — transport, contracts and composed evidence

- **B · Mock and service adapters** owns `services/mock-core`, typed command/query adapters and
  shared cache invalidation. Implement new and formerly stubbed paths with the same shapes,
  event order and access semantics. Isolate fixtures in mock transport and expose only served
  paths. Exercise rollback, stale requests, reconnect, cross-window updates and empty data.
- **C · Contract suites** owns `test/contract` and isolated fake HTTP fixtures. Add both-leg cases
  for each path in §2.1, including the two existing stubs. Run successful round trips wherever
  supported and typed failures where the headless host lacks OS capability. Pair each unavailable
  branch with a success via a real adapter elsewhere. Keep active-path accounting, sensitive
  canaries, command rankings, S7 and S14 in the full project.
- **V · Integration tests** owns new dedicated `core/api/compose/m4-*.test.ts` suites and
  performance fixtures. Use temp migrated DB, normal factories, injected clock, IDs, random source
  and isolated files. Substitute only external effects. Coordinator owns the production wiring
  and fixes gaps before proceeding. Exercise the integration matrix below.

### 3.7 Wave 6 — desktop and web

| Owner              | UI paths and required cases                                                                                                                                                                                                                                                                                                                                                          |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R1 agents          | `features/agents`, skills library and viewer. Migrate row 9 to Core data and commands, retain editor/editorKey locally, remove temporary ID generation. Exercise version conflict, trust source, enable, search, deletion/Undo, import review, storage, memory pins and revisions, knowledge progress, citations, artifact versions, reveal, download, missing states and reconnect. |
| R2 chat and search | `features/chat`, composer and `features/search`. Replace estimated fixture context with snapshots, dropped counts, pending, source and runtime controls. Wire slash commands, switch progress, summary focus and notices. Cover upload, drop, clipboard, cancel, retry, attachment-only sends, model degradation warnings, audio input/output, search ranges and knowledge links.    |
| R3 settings        | `features/settings`, onboarding and related storage/profile surfaces. Wire explicit model and OCR consent with manifest sizes, download failures and provider estimate confirmations, review prior settings, avatar upload/clear, backup Add agents with private staged review, recount and cache clearing.                                                                          |

Each owner supplies feature-local translations, web tests, Electron cases in separate files and
an inventory of remaining legacy reads. Coordinator owns shared route registration, common strings,
service exports, deep-link parser, ratchet updates and integration of overlapping dialogs.
Read `docs/design-system.md` before editing UI. Verify keyboard, focus, reduced motion, both locales
and themes. Preserve the viewer's UI-only state. No invented count, permanent skeleton or hidden
feature when a later producer is unavailable.

### 3.8 Composition matrix

| Start through a real client                                     | Verify after the actual commit                                                                                                                            |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Upload → send → read → switch model → replay                    | Authorization and byte identity, degraded and native inputs, exposed flag, refs after deletion and no dangling previews.                                  |
| Web search or marked file → knowledge → memory and skill writes | Exact URL and provenance persist, pending writes need the right approval, denied writes stay invisible, approved writes appear in the next frozen turn.   |
| Grant → agent export/import → commit → fork                     | Client isolation, masked review, mapped reply IDs, no external authority, forced taint, cache/index/usage consistency and recoverable cleanup on failure. |
| File tool → artifact → viewer → rename → delete → restore       | Scope enforcement, event cursor, search invalidation, frame isolation and accounting before and after restart.                                            |
| Long priced conversation → compact → smaller window → restart   | No transcript mutation, summary charged once per actual call, valid history pairs, S7 and S14, L06 AC 64/70, waiting-input answer delivery after restart. |
| Worker failure → restart → resume → delete                      | No duplicate charges or chunks, resumable progress, GC and weekly ref repair, query results scoped after restore with and without vec.                    |

## 4. Security invariants and reviews

- Treat files, archives, model output, old settings, worker messages, imported rows and remote
  records as untrusted. Validate at each boundary, including decoded size. Bound path counts, total
  expanded bytes, ratio, nesting, file types, recursion, CPU and cancellation. Check real roots,
  reparse points, final handles, races, hard links and platform aliases. Reuse L09's workspace
  checker and quarantine. Reject on ambiguity before side effects. No raw RPC paths for grants.
- Use the effective signed agent scope including narrowing overlays. Revalidate after awaits.
  External runs use their isolated conversation directory, own skills only, no workspace memory,
  no agent memory unless specifically allowed, and no knowledge without opt-in. Every injected
  knowledge snippet is enveloped. Exposure gates persistence independently of taint. Link, git,
  connector, forced and marked-file content taint. Pin, workspace memory, global skill and external
  writes always ask. Persist original caller and provenance across a deferred replay.
- Core-only credentials and secret references. No secret in logs, event payloads, errors, rendered
  views, exported packages, URLs, test recordings or subprocess arguments. Child environments are
  allow-listed. Do not execute imported scripts, Git hooks or converter content. Route network work
  through guarded, explicitly permitted adapters. Confirm trust, model boundary, budget, kill and
  redirects again before each paid or network step.
- A blob ID alone never authorizes access. Resolve a live visible owner including derivative chains
  with cycle limits, and recheck after asynchronous reads. Keep device data on the existing RPC
  transport. No public file endpoint. A frame can load its registered initial target only.
  Sandbox with scripts only, no referrer, strict response headers, matching meta CSP and bootstrap,
  parent message source validation, no unrestricted navigation, network, WebRTC or shared storage.
  A device page has a 10 MB total and 5 MB per-file limit, with omissions reported.
- High risk areas are archive schema validation, real filesystem writes, HostBridge and renderer
  isolation, usage charging, privacy across agents, persistent approval and context replay. Conduct
  at most three adversarial rounds for the entire milestone. First split by trust boundary, then
  retest fixes and interactions, then resolve remaining blockers. Record severity, evidence, owner,
  reproducer and regression commit. Every finding gets a failing test first. After round three a
  remaining blocker keeps the gate open. Record options and recommendation in
  `docs/plan/decisions-pending.md` and continue only independent work.

## 5. Merge, verification and exit

Merge serially in package order within each wave after dependencies are ready. Use clean worktrees
based on the published team commit. Serialize installs, tests, builds and benchmarks. Retain each
command's exit code and log. Check markers and staged whitespace before every commit, preserve both
sides of integration conflicts and use a non-fast-forward merge with a green `pnpm check` after each.
Run focused failures before fixes, then the owning package and composition suites under load.
Do not hide a flaky test behind a longer timeout. Publish only through the designated working branch.

### 5.1 Measurements and external evidence

Record commands, commit, OS, architecture, CPU, RAM, sample count, fixture hash, warm-up, cold/warm
distribution, units, result and target in `docs/testing/verify-log.md`. Mark actual measurements
separately from targets, synthetic numbers and unsupported machines. Provide reproducible fixtures.

| Owner | Verification workload and target                                                                                                                                                                                                                                                              |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E     | L11 §8 warm recall p95 ≤40 ms, list p95 ≤20 ms, remember ≤30 ms plus embedding, ≥200 texts/s backfill in batches of 64 on four cores, KNN under 5 ms at 2,500 × 384. Report loaded embedder RSS against L27's 250 MB allowance.                                                               |
| E + K | ADR 0005 engine and trained-data licenses and bytes, English and Portuguese recognition on each available OS, 150 dpi, 60 s timeout/page, peak RSS, latency/page and simultaneous query and backfill throughput with and without OCR. Add measured budget to L13 §8.                          |
| K     | L13 §8 100-page PDF ≤30 s on four cores, 100k chunks/agent query p95 ≤60 ms, writes ≤8 ms in batches ≤500, unchanged 5,000-file sync ≤3 s. Preserve a 20 MB PDF fixture for B14 with M8 reports.                                                                                              |
| X + S | L07 §8 p95 ≤20 ms for 1,000-message assembly and ≤5 ms for usage, prune ≤50 ms, fake-provider cache reuse ≥70%. L12 §8 600-skill index p95 ≤5 ms, list ≤25 ms, materialize 50 ≤150 ms, stage 20 MB ≤1 s.                                                                                      |
| U + A | L14 §8 20 MB upload ≤300 ms, 12 MP image ≤400 ms, thumbnails warm ≤150 ms and cold ≤2 s, 2,000-item list ≤30 ms/page, watcher update ≤1 s, reconciliation of 100k blobs off-thread.                                                                                                           |
| F     | L03 AC 15/35/55 with a controlled packet observer. Witness first navigation, blocked redirects, DNS hints, preconnect, WebRTC, PAC changes on register and expiry, exact MCP connect host and complete artifact isolation. A request interceptor alone cannot establish zero network packets. |

Verify SDK search variants and prices against evidence and the fake HTTP stream. Keep real vendor
smoke optional and separate. Record unverified claims and the exact missing machine or account.
Never use a real provider credential in fixtures. Track measured misses with owner and reproduction
steps. Do not count a fake adapter result as a real worker, OS, connector or packet measurement.

### 5.2 Exit gate

Evidence on 2026-12-16 at [`ce10d4ab`](https://github.com/ryan-mf-eloy/koda/actions/runs/49869367225). Commands ran serially on a clean tree.
The [acceptance index](m4-acceptance-evidence.md) identifies the fixtures and
the [verification log](../testing/verify-log.md#m4) distinguishes measurements
from reference-device targets.

- [x] **Contract and storage freeze.** Compared the 28 queries and 62 commands with the
      metadata and version 0.5.0. The six migrations in `39b4395a` are unchanged.
      Four additive migrations followed. The fresh, populated, rollback, downgrade,
      signed-default, file-grant, schema hash and restore tests passed, including the
      dynamic tables with and without SQLite vector support. See [upgrade cases](m4-acceptance-evidence.md#upgrade-and-recovery-23).
- [x] **Routes.** The actual and mock routers answered 306/306 paths, including
      `storage.importAgents` and `storage.recount`. The 303 production paths exclude
      three test procedures. Validated data or frames reached both sides on 268 test
      paths (265 production). The real leg had 38 paths with only a typed refusal,
      the mock had 20. Of 92 M4 paths, 67 produced successful values on both sides.
      See the [permitted fixtures](m4-acceptance-evidence.md#permitted-paths-outside-the-headless-matrix)
      for the other 25. These include a desktop import with a client-bound grant.
- [x] **Coverage and composition.** Matched all 186 §3.1 identifiers to passed titles
      in referenced files. The dedicated run passed 1,229 cases in 152 Node and
      renderer suites, including 23 supplementary suites. Four Electron and two
      contract files supply further references. The [six flows](m4-acceptance-evidence.md#composition-38)
      cover grants, provenance, replay, recovery, settlement and repair.
      `pnpm spec:coverage --tighten` at `8552a1b5` and the subsequent ratchet record
      610/1,360 named criteria. Two more are checklist-only. Strict mode still
      reports 748 missing identifiers and 99 verification references for M5–M11.
- [x] **Desktop and renderer.** L30 accounts for 23/32 stores. Fourteen are UI or
      device state and nine use the Core. The legacy ratchet measured 50 literal
      matches, including one comment. The 49 calls span 38 files. The locale, browser
      accessibility, mock separation and desktop checks passed. S7 and S14 passed
      through a real Core with simulated providers. L06 AC 64 and 70 passed, including
      five external retry states and stopping with an unknown delivery result.
- [x] **Three reviews.** [Round 1](adversarial-m4-round1.md) found 2 blockers, 27 major
      and 7 minor issues. [Round 2](adversarial-m4-round2.md) found 2 blockers, 16 major
      and 4 minor issues. [Round 3](adversarial-m4-round3.md) considered blockers
      only and found one. The reports identify reproductions, corrections and tests.
      All 59 findings are resolved. R546 limits paid rereads to the affected reader.
- [x] **Measurements and external checks.** The [frame lab](../testing/frame-isolation.md)
      passed both scenarios with zero packets to the denied TCP and UDP destinations.
      The observer covers controlled Linux IPv4 endpoints. Measurements include local
      OCR and E5, SQLite retrieval, ingestion, skills, context, uploads and artifacts.
      M11 owns the E5 memory excess, slow writes and the synchronous price estimate.
      M8 and M11 own B14. See [device and account checks](../testing/manual-checklist.md#context-checks-on-reference-devices)
      for limits on native, packaged, live-provider and signed builds.
- [x] **Local verification.** `CI=1 pnpm check` passed 5,994 tests with 17
      skips three consecutive times. The 11 Linux-only cases passed in the 93-test
      sandbox run. Four opt-in measurements ran separately. Two Windows cases are
      platform-gated. Formatting, build, release bundle and inspection for test hooks
      passed. The mock contract passed 179/352 on macOS and 177/352 in the Linux VM.
      The combined contract passed 351/352 on both, with the PWA reserved for M10.
      `pnpm e2e -- --trace off` passed 149 cases. The Linux desktop command
      `xvfb-run -a pnpm e2e:electron` passed all 49. The sandbox VM and
      Ubuntu 26.04 each passed the same 49 cases without retries.
- [x] **Integration and CI.** The [four required jobs](https://github.com/ryan-mf-eloy/koda/actions/runs/49869367225) passed. Ubuntu passed
      6,004 tests (7 skipped), macOS 5,994 (17 skipped), Windows 5,925 (85 skipped).
      The sandbox ran on Ubuntu and macOS. Ubuntu also passed the 149 browser
      and 49 desktop scenarios. The contract job passed 177 mock and 347
      combined cases. Four additional sandbox cases passed in the VM. The optional
      vendor smoke did not run. The L-docs, 297 decisions in R243–R552, ADRs 0028–0053,
      [architecture](../architecture.md#context-and-local-data), README, evidence
      and [handoff](handoff.md) track what shipped and what still needs a real host.

### 5.3 Later producers and retests

| Milestone | Remaining variant to prove with its producer                                                                                                                                                                                                                                                              |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M5        | L15/16 MCP Apps, live connector account grants and revocation, Notion/Confluence search and fetch names and Drive/Dropbox/Microsoft field verification, connected search fallback, skill availability and actual bridge attachments. Preserve configurable OAuth metadata origin pending an owner domain. |
| M6        | L05 working roots, CLI discovery, trust and process lifetime per runtime, native-to-CLI handoff, catch-up, real post-run file scans and git checkpoint paths. Verify 64-character SHAs, egress repo IDs and runtime acknowledgments with the genuine adapters.                                            |
| M7        | L17–19 real task origin, routines paused on import and enabled locally only, assignment and delegation caps, external instructions including S15, webhook schema, durable notifications and inbox consumers.                                                                                              |
| M8        | L21/22 reconciliation by purpose against paid runs and fees, reports and status-bar sync, full B14 workload with the ingestion fixture.                                                                                                                                                                   |
| M9        | L23 browser and desktop isolation, capture permissions, takeover and kill behavior alongside active artifact frames.                                                                                                                                                                                      |
| M10       | Device and host transports, encrypted blob resolver, actual PWA srcdoc, remote installs, snapshots, offline deferred replay, copy restrictions, mirror isolation and SSH workspace. Keep L06 AC 45/60/62/66, L08 AC 13 SSH and L03 AC 31/40/41 with their owners.                                         |
| M11       | L03 AC 39, native path verification, signed packaged worker assets and protocols, Windows Job Objects, general reader and backup offloading, CPU and final B14, full Electron matrix, release and real-machine checklist including M17.                                                                   |

These are second passes over concrete producer boundaries. They do not defer the M4 fake-host,
fake-CLI, connector, device, grant, charge or approval cases. The L12 §11 runtime spike and L13 §11
vendor spike remain with their named owners. No vendor name or platform guarantee is assumed.
