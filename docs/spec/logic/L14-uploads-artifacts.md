# L14 — Uploads, voice and artifacts

## 1. Purpose and scope

This document owns files that move between people, agents and models:

- **Blobs**: which owners hold references to L02's content-addressed store, the derivatives
  computed from blobs, when references are taken and released, and quotas.
- **Uploads**: files a person attaches (composer, knowledge, skill files): real MIME detection,
  size and count limits, image downscaling, and per-model adaptation of PDFs, images and audio.
- **Voice**: dictation in the composer and `audio` blocks, through provider transcription and speech
  when a path exists; otherwise the controls stay visible, disabled, with a link to connect one.
- **Artifacts**: files an agent produces in its output folder, tracked with versions and origin,
  reconciled when edited, moved or deleted outside Koda, previewed through converters for all 9
  `ArtifactType`s into `ArtifactContent`, opened in the OS, and HTML pages rendered in opaque-origin
  frames.

Not covered: the blob tables, write path, GC job and disk states (L02 §2.2, §5.6, §5.12), the
custom-protocol registration and CSP plumbing (L03), file and shell tools (L08), how attachments
enter the prompt order (L07), model capability data (L04), per-agent storage totals and limits
(L10 §5.7), the encrypted transport that carries blob bytes to paired devices (L24) and the PWA's
blob resolver (L30).

Screens served: composer attachments and voice button, user message attachments, `audio`, `images`
and `artifact` chat blocks, the editor's Artifacts section, artifact tiles and thumbnails, the
artifact viewer, Home panel Files tab, the Storage section's artifact numbers.

## 2. Data model

**`blobs`, `blob_refs`** are L02's (§2.2). This module's owner kinds for `blob_refs.owner_kind`:

| `owner_kind`        | `owner_id`                         | Taken when                              | Released when                                                            |
| ------------------- | ---------------------------------- | --------------------------------------- | ------------------------------------------------------------------------ |
| `upload`            | `upl_…` (pending)                  | `uploads.commit` / `fromPaths`          | converted to the final owner, or 24 h later                              |
| `attachment`        | `<message_id>:<ord>`               | message sent                            | message deleted (conversation delete, L06)                               |
| `derivative`        | `<source_blob_id>:<kind>:<params>` | derivative computed                     | source blob GC'd, or derivative unused 30 days                           |
| `artifact_version`  | `<art>:<version>`                  | version recorded                        | version pruned or artifact purged                                        |
| `artifact_download` | opaque per-request id              | current file staged                     | ten minutes, restart or invalidation                                     |
| `knowledge_item`    | `kno_…`                            | knowledge upload added (L13)            | item removed                                                             |
| `skill_file`        | `<skl>:<version>:<path>`           | skill version saved (L12)               | version pruned or skill purged                                           |
| `template_skill`    | `<tpl>:<name>:<path>`              | template saved (L10)                    | template purged                                                          |
| `audio_block`       | `<message_id>:<blockIndex>`        | speech generated                        | message deleted                                                          |
| `image_block`       | `<message_id>:<blockIndex>`        | local image or file displayed or copied | slot replaced, retry discards it, message deleted or conversation purged |

A structured image, card cover, link image or favicon with a local blob URL, and the `blobId` of a
`file` block, can retain one digest per message and block. Multiple distinct images in a block each hold a reference.
Resolve a read against the current digest in that exact slot and the conversation's visibility.
Text and links in actions cannot acquire an image reference. The read-only reconciliation worker
uses the same projection as the writer (R331).

During `render_block` the media adapter stages images as `tool_result` references tied to the
call. In the block transaction, move only its temporary image references to `image_block`.
Preserve any independent tool payload, including one with the same digest. A later tool in the
same session can reuse a visible image on the current branch, after checking the exact block
against its reference. It cannot use a digest from a discarded, superseded or deleted message,
a different session or a deleted conversation (R337). The media resolver applies this lookup
before opening a digest in a new tool call. It still verifies storage status and MIME type
on every resolution, whether the owner is a tool result or an image slot (R350).

**`blob_derivatives`** — `source_blob_id`, `kind` (`model-image`\|`display-image`\|`thumbnail`\|
`pdf-text`\|`transcript`\|`waveform`\|`page-inline`), `params` TEXT (e.g. `2048:jpeg:85`; for `page-inline`, source = the
entry file's blob and params = `<art_id>:<version>`, §5.9), `blob_id`, `meta` JSON
(`width`, `height`, `pages`, `durationMs`). PK (`source_blob_id`, `kind`, `params`).

**`uploads_pending`** — `id` `upl_<ulid>`, `principal`, `name`, `declared_size`, `received_bytes`,
`temp_path`, `expires_at` (+1 h), `created_at`. A committed upload persists its `declared_hash`
(if supplied), `blob_id`, width, height, duration, page count and flags. Its lifetime becomes
24 hours. A claim transfers ownership before removing the receipt.
The stored flags object may also hold exactly 64 waveform samples between zero and one.
These samples stay out of public upload flags. Only audio presentation uses them (R272).

**`message_attachments`** — `message_id` FK→messages CASCADE, `ord`, `blob_id`, `name`, `mime`,
`size_bytes`, `width` NULL, `height` NULL, `duration_ms` NULL, `page_count` NULL, `flags` JSON
(`executable`, `extension_mismatch`). PK (`message_id`, `ord`).

**`artifacts`**

| Column                                       | Type           | Null | Default     | Notes                                                                |
| -------------------------------------------- | -------------- | ---- | ----------- | -------------------------------------------------------------------- |
| `id`                                         | TEXT PK        | no   |             | `art_<ulid>`                                                         |
| `agent_id`                                   | TEXT FK→agents | no   |             |                                                                      |
| `title`                                      | TEXT           | no   |             | file name shown (basename)                                           |
| `path`                                       | TEXT           | no   |             | absolute path; UNIQUE among `state = 'present'`                      |
| `type` / `kind` / `source` / `extension`     | TEXT           | no   |             | §5.8                                                                 |
| `summary`                                    | TEXT           | no   | `''`        | from `create_artifact` or the first 200 chars of extracted text      |
| `size_bytes`                                 | INTEGER        | no   |             | current file                                                         |
| `content_hash`                               | TEXT           | no   |             | sha256 of the current file                                           |
| `file_key`                                   | TEXT           | yes  |             | `dev:ino` (POSIX) or volume serial + file id (Windows)               |
| `mtime_ms`                                   | INTEGER        | no   |             |                                                                      |
| `current_version`                            | INTEGER        | no   | 1           |                                                                      |
| `origin_kind` / `origin_id` / `origin_label` | TEXT           | yes  |             | `conversation`\|`task`, id, label at creation (`#launch`, `KODA-44`) |
| `run_id`                                     | TEXT           | yes  |             | run that created it                                                  |
| `transparent`                                | INTEGER        | yes  |             | images                                                               |
| `state`                                      | TEXT           | no   | `'present'` | `present` \| `missing` \| `deleted`                                  |
| `state_changed_at`                           | INTEGER        | no   |             |                                                                      |
| `created_at` / `updated_at`                  | INTEGER        | no   |             |                                                                      |

Indexes: (`agent_id`, `state`, `updated_at DESC`), (`file_key`), (`content_hash`).

**`artifact_versions`** — `artifact_id` FK CASCADE, `version`, `blob_id` NULL (NULL when the file
was over the 50 MB versioning cap, §5.6, so no copy exists), `size_bytes`, `content_hash`, `author`
(`agent`\|`external`\|`user`), `run_id` NULL, `created_at`. PK (`artifact_id`, `version`).

**Preview cache** — files under the data dir's `cache/agents/<agentId>/previews/<art>-<version>.json`
(counted as agent cache, L10 §5.7). Thumbnails use the suffix `-thumbnail.json`. Cache reads
verify the version digest, title, purpose and content shape. Only a matching private display
URL can be reused for an image.

## 3. Contract

### 3.1 Uploads and blobs

The JSON representation of `bytes` is padded base64 on both transports. The 1 MiB upload and
256 KiB read limits apply to decoded bytes. The append request permits 1,400,000 bytes on the
wire to allow the encoded chunk plus metadata. The committed `uploadId` proves ownership
independently of content deduplication. Validate it against the server receipt whenever an
upload is claimed. A digest alone grants no access. Blob URLs use `?derivative=display-image`
or `?derivative=thumbnail` for display variants. Frame hostnames use 16 random bytes encoded as
32 lower-case hex digits so URL case folding cannot change them.

| Name                | Kind    | Input                                                                                  | Output                                | Principal      | Errors                                                         |
| ------------------- | ------- | -------------------------------------------------------------------------------------- | ------------------------------------- | -------------- | -------------------------------------------------------------- |
| `uploads.fromPaths` | command | `{ grants: PathGrant[] }` (tokens issued by main for files the user picked or dropped) | `UploadRef[]`                         | local-only     | `upload.grant_invalid`, `upload.too_large`, `upload.not_found` |
| `uploads.begin`     | command | `{ name, size, sha256? }`                                                              | `{ uploadId, chunkBytes: 1 048 576 }` | remote-allowed | `upload.too_large`, `upload.quota`                             |
| `uploads.append`    | command | `{ uploadId, offset, bytes }`                                                          | `{ received }`                        | remote-allowed | `upload.offset_mismatch`, `upload.expired`                     |
| `uploads.commit`    | command | `{ uploadId, sha256 }`                                                                 | `UploadRef`                           | remote-allowed | `upload.hash_mismatch`, `upload.expired`                       |
| `uploads.cancel`    | command | `{ uploadId }`                                                                         | ok                                    | remote-allowed | —                                                              |
| `blobs.url`         | query   | `{ blobId, derivative?: 'display-image'\|'thumbnail' }`                                | `{ url }`                             | remote-allowed | `blob.not_found`, `blob.forbidden`                             |
| `blobs.read`        | query   | `{ blobId, derivative?: 'display-image'\|'thumbnail', offset, length ≤ 262 144 }`      | `{ bytes, totalBytes, mime }`         | remote-allowed | `blob.not_found`, `blob.forbidden`, `blob.range_invalid`       |

`UploadRef` = `{ uploadId, blobId, name, mime, sizeBytes, width?, height?, durationMs?, pageCount?, flags }`.
An MCP resource chosen for a session uses the same principal-bound upload
receipt, file inspection and expiry as a file placed in the composer (R752).

An `UploadRef` is held by an `upload` ref for 24 h; sending the message, adding knowledge or
saving a skill file converts it into the owner's ref.

`blobs.url` checks that the principal can see an owner of the blob and returns L02's
`koda-blob://<id>` (with the derivative as a query parameter). **Visibility** is stated per owner
kind (L02 §2.2), and a principal other than `local-desktop` may read a blob only through an owner
kind with a rule in this table; a blob whose only refs are of other kinds (tool results, session
blobs, exports and the other kinds of L06, L07, L08, L16, L18, L20) is `blob.forbidden` for it:

| `owner_kind`                               | A principal may read the blob when                                               |
| ------------------------------------------ | -------------------------------------------------------------------------------- |
| `attachment`, `audio_block`, `image_block` | it can read the conversation holding the message (L06)                           |
| `artifact_version`                         | it can see the artifact's agent (L10), and the artifact is not `deleted`         |
| `artifact_download`                        | same principal, unexpired grant and same visible current file (R305)             |
| `upload`                                   | it is the principal that created the pending upload                              |
| `knowledge_item`                           | it can see the item's agent                                                      |
| `skill_file`, `template_skill`             | it can see the skill (L12 `skills.get`) or the template (L10 `agents.templates`) |
| `derivative`                               | it may read the source blob by a row above                                       |

Temporary download grants apply when the current file has no version copy. Verify the streamed
digest and size before binding the reference. Keep authority in memory for ten minutes and
recheck the principal, agent access, present state, current version and digest at each read.
An expired grant no longer permits reads even before maintenance releases the ref. Drop leftover
refs at boot and remove them from exported and restored copies. The stored version stays unchanged.

`local-desktop` reads referenced blobs subject to private and temporary restrictions (§5.1).
An attachment, image or audio block requires a live message and conversation even on the
desktop. Retained rows after deletion cannot authorize a URL, protocol lookup or byte range.
A separate live owner can still grant access to the same bytes (R510).

Every DTO that carries an image or file source uses that same form for every
principal. The Core matches both the blob id and owner id to the live record. It follows at most
eight entries in a derivative chain and rejects cycles. A location or range is checked again after
file I/O, including after a cold conversion. The desktop renderer loads it through the protocol handler (L03). A paired device has no
such protocol and there is no HTTPS blob route (edge#23): the PWA's resolver (L30) parses the id and
reads the bytes over the encrypted `/rpc` channel with `blobs.read` (owned here, R43: chunked,
≤ 256 KiB per call, same visibility check as `blobs.url`; L24 states the device scope that may call
it), then serves them as object URLs from its LRU (L30).

**Ports for other modules** (L08 and Core modules; not RPC): `blobs.putStream(stream, { maxBytes })
→ { blobId, sizeBytes }` (fails `upload.too_large` past `maxBytes`; L08 passes its per-tool-result
cap of 64 MB), `blobs.getStream(blobId)`, `derivatives.get(blobId, kind, params)` (image downscale,
`pdf-text`, `transcript`, §5.4) and `audio.waveform(blobId, peaks = 64)`.

### 3.2 Voice

| Name                    | Kind    | Input                                        | Output                                                                                                                                                                                                                                                                             | Principal      | Errors                                              |
| ----------------------- | ------- | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | --------------------------------------------------- |
| `voice.capabilities`    | query   | `{ agentId? }`                               | `{ dictation: boolean, speech: boolean, route?: { kind: 'local' } \| { kind: 'provider', providerId, model }, via?: { providerId, model }, needs?: ('transcription-model' \| 'speech-model')[] }`. `route` is the way of the microphone, `via` the model for an attached recording | remote-allowed | —                                                   |
| `voice.transcribe`      | command | `{ upload: UploadRef, agentId?, language? }` | `{ text, durationMs }`                                                                                                                                                                                                                                                             | remote-allowed | `voice.unavailable`, `voice.too_long`, `provider.*` |
| `voice.speak`           | command | `{ messageId, blockIndex?, voice? }`         | `{ audioBlock }` (appended to the message)                                                                                                                                                                                                                                         | remote-allowed | `voice.unavailable`, `voice.too_long`               |
| `voice.setup`           | query   | `{}`                                         | `{ with, language, route, models, local: LocalSpeech, speech }` (§5.5.1)                                                                                                                                                                                                           | remote-allowed | —                                                   |
| `voice.downloadModel`   | command | `{}`                                         | `{ ok }`; the yes of a person to the download, and "Try again"                                                                                                                                                                                                                     | local-only     | `voice.unavailable`                                 |
| `voice.removeModel`     | command | `{}`                                         | `{ ok }`; ends a download, or deletes the model and takes the yes back                                                                                                                                                                                                             | local-only     | —                                                   |
| `voice.microphone`      | query   | `{}`                                         | `{ state }` of the permission of the system (§5.5.2)                                                                                                                                                                                                                               | local-only     | —                                                   |
| `voice.allowMicrophone` | command | `{ action: 'ask' \| 'settings' }`            | `{ state, openedSettings }`                                                                                                                                                                                                                                                        | local-only     | —                                                   |

### 3.3 Artifacts

| Name                       | Kind    | Input                                                                       | Output                                                                                                                                                                 | Principal                                                                                                                          | Errors                                           |
| -------------------------- | ------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `artifacts.list`           | query   | `{ agentId, type?, query?, sort?: ArtifactSort, cursor?, limit≤200 = 100 }` | page of `Artifact` (`state = 'present'`)                                                                                                                               | remote-allowed                                                                                                                     | `agent.not_found`                                |
| `artifacts.ofConversation` | query   | `{ conversationId, limit≤100 = 50 }`                                        | `{ items: Artifact[], total }`: present files that the runs of this conversation and of the conversations of its workers made or changed, of every agent, newest first | remote-allowed                                                                                                                     | `artifact.not_found`                             |
| `artifacts.get`            | query   | `{ id }`                                                                    | `Artifact & { versions }`                                                                                                                                              | remote-allowed                                                                                                                     | `artifact.not_found`                             |
| `artifacts.content`        | query   | `{ id, version?, purpose: 'thumbnail'\|'viewer' }`                          | `ArtifactContent \| null`                                                                                                                                              | remote-allowed                                                                                                                     | `artifact.not_found`                             |
| `artifacts.frameUrl`       | query   | `{ id, version? }` (type `page`)                                            | `{ url }` (`koda-artifact://<token>/<entry>`, 10 min)                                                                                                                  | local-only (devices render a `page` artifact from `artifacts.content { purpose: 'viewer' }` in a frame of the shell instead, §5.9) | `artifact.not_page`                              |
| `artifacts.open`           | command | `{ id }`                                                                    | ok                                                                                                                                                                     | local-only                                                                                                                         | `artifact.missing`, `artifact.path_forbidden`    |
| `artifacts.reveal`         | command | `{ id }`                                                                    | ok                                                                                                                                                                     | local-only                                                                                                                         | `artifact.missing`                               |
| `artifacts.download`       | command | `{ id, version? }`                                                          | desktop: `{ path }` via save dialog; remote: `{ blobId, name, sizeBytes }`, read with `blobs.read`                                                                     | remote-allowed                                                                                                                     | `artifact.not_found`, `artifact.no_version_copy` |
| `artifacts.rename`         | command | `{ id, title }`                                                             | `Artifact`                                                                                                                                                             | remote-allowed                                                                                                                     | `artifact.name_invalid`, `artifact.name_taken`   |
| `artifacts.delete`         | command | `{ ids: ID[] }` (≤ 500)                                                     | `{ freedBytes }`                                                                                                                                                       | remote-allowed                                                                                                                     | —                                                |
| `artifacts.restore`        | command | `{ ids: ID[] }`                                                             | `Artifact[]`                                                                                                                                                           | remote-allowed                                                                                                                     | `artifact.restore_conflict` (path now taken)     |
| `artifacts.restoreVersion` | command | `{ id, version }`                                                           | `Artifact`                                                                                                                                                             | remote-allowed                                                                                                                     | `artifact.not_found`, `artifact.no_version_copy` |
| `artifacts.track`          | command | `{ agentId, path }` (a file the automatic rules skip, §5.6)                 | `Artifact`                                                                                                                                                             | remote-allowed                                                                                                                     | `artifact.not_found`, `artifact.path_forbidden`  |
| `artifacts.rescan`         | command | `{ agentId }`                                                               | `{ added, changed, missing }`                                                                                                                                          | remote-allowed                                                                                                                     | —                                                |

The Artifacts "New" menu asks the agent to start a file: the renderer composes the request in the
user's language and calls `sessions.send` on the agent's DM (L06); no artifact command is involved.

**Search source** (L25 §2.1): `SearchSource.document('artifact', artifactId)` returns `{ title,
body, keywords: extension and agent name, parentId: agentId, hidden: false, updatedAt }`,
or `null` when the artifact is not `present`. The body contains the first 32 KB of extracted
text. Prepend a distinct summary on its own line. Omit a summary that is already a prefix
of the text, including the automatic summary, so each occurrence appears once in the snippet.

### 3.4 Tool semantics (schemas in L08)

`create_artifact` (schema in L08: `title`, `type`, `path` relative to the output folder, `content`
or `from_path`, `summary`) writes the file atomically, then registers it (§5.6); a declared `type`
that contradicts the sniffed type is corrected to the sniffed one. File write/edit tools whose target is inside
an output folder call the same registration. `read_attachment { messageId, ord, pages? }` returns
text or page images of an attachment (§5.4).

In an external-instruction run (L09 §5.6.1) the output folder is the per-thread subfolder
`<outputDir>/external/<cnv_id>/` (created on first use): `create_artifact`'s `path`, `from_path` and
the write tools resolve against it, and every artifact tool the run can call sees only artifacts
whose origin is that conversation (core5#5).

### 3.5 Domain events

Names follow L18 §2.6 (work#23).

| Event                                                                                               | Persisted | Payload                            | Consumers                                   |
| --------------------------------------------------------------------------------------------------- | --------- | ---------------------------------- | ------------------------------------------- |
| `artifact.created`, `artifact.updated` (`version`, `author`), `artifact.moved`, `artifact.restored` | yes       | `{ artifactId, agentId }`          | `search` (L25 indexes title, summary, text) |
| `artifact.deleted` (`reason: 'user' \| 'purged' \| 'untracked'`), `artifact.missing`                | yes       | `{ artifactId, agentId, reason? }` | `search` (removes the row, work#40)         |

Change-feed topic `artifacts:<agentId>`. Consumed: `run.completed` (L06, CLI-runtime output scan),
`agent.updated` with `fields` containing the output folder (L10; rewatch). Agent delete reaches
this module as a port call of L10 §5.4.

## 4. State machines

### 4.1 Artifact

| From \ Event | content change (agent or external)            | rename/move inside watched folders | file gone (watcher/scan) | `delete` (user)              | `restore`                             | 30 days in `missing`/`deleted` (system) |
| ------------ | --------------------------------------------- | ---------------------------------- | ------------------------ | ---------------------------- | ------------------------------------- | --------------------------------------- |
| `present`    | `present`, version+1                          | `present`, path updated            | `missing`                | `deleted` (file to OS trash) | —                                     | —                                       |
| `missing`    | `present` (same `file_key` or hash reappears) | `present`                          | —                        | `deleted`                    | —                                     | purged                                  |
| `deleted`    | —                                             | —                                  | —                        | —                            | `present` (last version written back) | purged; version blob refs released      |

`missing` and `deleted` artifacts are hidden from lists and counted in no storage category except
their version blobs.

### 4.2 Pending upload

`begun` → (`append`)* → `committed` | `cancelled` | `expired` (1 h without `append`). Temp files of
expired uploads are deleted by the GC job. Resumable bytes live at
`blobs/uploads/<uploadId>`, outside both boot-swept temporary directories and the exported SHA
tree. The Core derives this location from a validated id, ignoring paths in stored rows. At boot it
restores workspace reservations, discards unowned parts and preserves live parts if quota is
temporarily unavailable. An append at the durable offset replaces any uncommitted tail. A failed
hash check discards the part and its receipt. A portable import discards pending ownership and
per-message transcription choices tied to the original connections.

### 4.3 Blob

L02 §4.1. This module only adds and removes refs as in §2.

## 5. Rules and limits

### 5.1 Blob store

Daily retention expires unclaimed receipts and releases retained artifact trash (R374).
Before both orphan reconciliation and garbage collection, reconcile receipt ownership
and derivative references. Failure prevents the sweep from deleting data.

The composed Core owns one upload intake and one artifact registry per profile. They share
storage accounting, the path review policy and the file store. Register and revoke desktop
window identities at the connection boundary. A disconnected window cannot issue new grants
or resolve a frame. Shutdown clears the registry of windows and stops the profile's watches
and media workers. The headless Core uses the same file and voice routes without OS dialogs
(R354).

CLI attachment copies have a local receipt in `cli_attachment_copies` with the
directory as primary key, approved root and a nonempty sealed proof. Revalidate the
current directory and authority before cleanup. Never transfer a cleanup receipt
across data replacement (R3233, ADR 0160).

Use the same verified handles as the local workspace for attachments and artifacts. An
external read must pass the current machine denylist and instruction quarantine. Open a
regular single-link file without following symlinks or waiting for a pipe. A directory handle
is valid only for its callback. Recheck the directory identity at the commit point. Private
storage has separate scopes for immutable blob reads, upload staging, preview and frame
caches, and artifact trash. None of them grants general access to the data directory (R324).

- **Write and GC** are L02 §5.6: streamed hash, dedupe by path, refs in the owner's transaction,
  24 h grace after the last ref (except version blobs released by pruning, §5.6 step 5), weekly
  orphan sweep.
- **Refs:** every owner kind in §2 adds and removes refs in its own transactions. A weekly
  reconciliation job (`blobs.reconcile`, L02 `jobs`) rebuilds the expected reference set from the
  owner tables, inserts missing refs and deletes refs whose owner no longer exists, before L02's
  sweep runs. Each owner kind of L02 §2.2, this module's and every other module's, registers a
  resolver in `blob-owners.ts` (`(ownerId) → exists`, and the expected refs of its table); the job
  never deletes, and never inserts, a ref of a kind that has no resolver, so a module that has not
  registered one cannot lose its tool results or session blobs to GC.
  A dedicated read-only worker compares the owner tables and existing references. It passes
  differences to the single writer in batches of at most 500 and waits for acknowledgement.
  The writer rechecks each association in the transaction so concurrent claims and deletions
  take precedence over an older scan. A failed scan stops the sweep.
  Verify weekly repair with the next GC still pending. A live knowledge item regains
  its missing reference before the sweep. After removal and expiry of the applicable
  grace and backup protection periods, GC reclaims its unshared bytes (R497).
  The skill version resolver excludes temporary `skill_file` owners with the prefixes
  `stage:`, `pending:` and `review:` (R304). L12 manages their lifetimes. Only local desktop
  may use a `review:<imp>:text:<ordinal>` ref to read a file. Check the one-hour expiry
  on each access and verify the digest on the open file. Other temporary owners never
  grant access. Independently visible copies retain their own authorization.
- **Derivatives** unused for 30 days (no read recorded) drop their `derivative` ref and are
  recomputed on demand. Reads by derivative id enforce the same age limit before the sweep.
- **Quotas:** the disk states of L02 §5.12 apply (`storage.disk_full` below 500 MiB free). In
  addition, a workspace limit `storage.workspaceLimitBytes` (L26), default unlimited, range 1 GiB –
  10 TiB, caps blobs + artifact files + caches; past it, new uploads fail `upload.quota` and
  artifact writes fail `storage.workspace_full`. Per-agent limits are L10 §5.7.

### 5.2 MIME detection

Content sniffing with `file-type` (magic bytes, first 4 100 bytes). When it finds nothing: valid
UTF-8 with no NUL in the first 8 KB is text, refined by extension (`text/markdown`, `text/csv`,
code types); otherwise `application/octet-stream`. The declared MIME and the extension are never
trusted; a mismatch between the extension and the sniffed type sets `flags.extension_mismatch`.
OOXML/ODF zips are told apart by their `[Content_Types].xml` / `mimetype` entry. Executables
(`application/x-executable`, `x-mach-binary`, `x-msdownload`, scripts with shebang) set
`flags.executable`; they can be attached and downloaded but are never run by Koda and never
auto-opened.

### 5.3 Upload limits

| Limit                         | Value                                              |
| ----------------------------- | -------------------------------------------------- |
| File size                     | 100 MB                                             |
| Attachments per message       | 10                                                 |
| Total per message             | 200 MB                                             |
| Image decode                  | ≤ 50 megapixels (larger: `upload.image_too_large`) |
| Audio for transcription       | ≤ 25 MB and ≤ 10 min                               |
| Pending uploads per principal | 20                                                 |

### 5.4 Per-model adaptation

Record exposure against the active session as soon as the assembler uses the
authorized parts of an upload (L09 §5.15, R499). A text conversion, a media
description and a native attachment have the same review requirement. Merely
listing a file or viewing its local preview does not expose the session.

Use the same native PDF and audio eligibility checks for composer warnings and
Core adaptation (R443). Require a positive measured page count. The Core repeats
the checks against the retained metadata and current model at each call.

A compaction decision applies to one attachment position. Skip that position before
reading bytes, converting media, allocating an image slot or starting transcription.
Keep the other attachments in their original order. A later model change cannot cause
a charge for the pruned file. The original remains available through an authorized
explicit read (L07 §5.5, R472).

**Local CLI copies (R3183).** Adapt only the current input message in the
run's active branch. A message inherited through a same-conversation handoff
requires the engine's check of the predecessor chain and sequence limits.
Check the sender, reader, retained attachment
references, compaction positions and current model again before dispatch.
Write the adapted parts under `.koda/attachments/<ULID>/` relative to the
authorized working root. A generated ordinal and media extension name each
file. Unsupported binary content stays a text placeholder. A copy never
grants access to an upload directory or blob store.

Store only a temporary local receipt in `cli_attachment_copies`. Bind its
purpose, root, generated directory, physical identities and generated file
manifest to the vault. Each file has an expected digest and size before its
bytes are written and a version stamp once complete. The receipt contains no
source filename or body. Recheck authority, identities and digest before
removing an unchanged copy. Preserve replacements, links, unknown entries
and unverifiable files. Remove only the empty owned leaf directory. A local
restart can retry cleanup after unlock. Copies in a replaced database cannot
grant removal authority.

An abort during creation still requires proof of the empty file. Once the
write begins, finish that single buffered part before honoring cancellation.
Do not start another part or dispatch a cancelled turn. Preserve any partial
file left by an interrupted write when its digest cannot be verified (R3185).

At context assembly (L07 asks, this module answers), each remaining attachment becomes one of:

| Attachment                | Model capability (L04 profile)            | Sent as                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Image                     | vision                                    | `model-image` derivative: long edge ≤ 2 048 px, ≤ 5 MB, JPEG q85 (PNG when transparent), EXIF stripped, auto-rotated; ≤ 20 images per request (older ones become text placeholders)                                                                                                                                                                                                                                                                                        |
| Image                     | no vision                                 | text placeholder `[image <name>, <w>×<h>]`; the composer warns before sending (§9)                                                                                                                                                                                                                                                                                                                                                                                         |
| PDF                       | native PDF input, ≤ 100 pages and ≤ 32 MB | the PDF                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| PDF                       | otherwise                                 | `pdf-text` derivative (L13 converter), up to 20 000 tokens inline, then a note that `read_attachment` reads more pages                                                                                                                                                                                                                                                                                                                                                     |
| Audio                     | audio input                               | the audio (≤ 25 MB)                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Audio                     | no audio input, transcription available   | `transcript` derivative as text, computed only when the transcription model (`voice.capabilities.via`, as for dictation, §5.5) is reachable from the session's model (L04 port `isReachable`, §5.9, §5.8 "Boundary for one-shot calls"), or when the user chose it for this attachment with the chip's "Transcribe with {provider}" (an explicit act at the composer, as dictation is); otherwise the placeholder row below applies and the composer warning of §9 says so |
| Audio                     | neither                                   | placeholder `[audio <name>, <duration>]`                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| DOCX/PPTX/XLSX/ODF, HTML  | any                                       | Markdown via the L13 converters, ≤ 20 000 tokens inline                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Text, code, CSV, JSON     | any                                       | inline text ≤ 100 000 chars, then truncated with a `read_attachment` note                                                                                                                                                                                                                                                                                                                                                                                                  |
| Video, archives, binaries | any                                       | placeholder with name, type and size                                                                                                                                                                                                                                                                                                                                                                                                                                       |

The composer binds each pending file to its upload receipt. A native drop requests grants
synchronously inside the trusted gesture. Refusal never falls back to a path or to reading
bytes. Clipboard and browser transfers resume only on explicit retry. Removing a chip
releases an unclaimed receipt. A failed send keeps the draft and files for retry. On success
each window reads attachment metadata from the committed row, including attachment-only
messages. Discard stale reads after a session switch or a deletion. The stored message
carries no upload handle (R365).

The composer's transcription chip sends a `sessions.send.transcriptions` choice for that upload
only. Each entry refers to an attached upload once and includes the qualified connection and
model id. Save the choice on the message attachment, never the shared blob. A later model
selection cannot inherit approval for a different destination. An archive import carries no
transcription permission. For direct dictation a selected agent can be passed to
`voice.transcribe` for model choice and accounting.

Derivatives are computed once per `(blob, kind, params)` in a worker and cached as blobs. Images use
`sharp` with the matching WebAssembly build in Linux Electron workers. The system GLib
loaded by Electron can conflict with the native binding and crash the entire Core. Upload
conversion and artifact previews share this choice. Standalone Node and the other desktops use
the native build ([ADR 0053](../../adr/0053-linux-image-workers.md), R550).
SVG text must survive rasterization. In Linux Electron, check the dimensions first and
render the in-memory SVG to a transparent canvas of that size with the local fonts.
Feed the resulting PNG to the same image pipeline. The original remains unchanged. Keep the same pixel
limit and block external asset resolution. A desktop test reads rendered pixels inside
a label so an otherwise correct but empty SVG cannot pass (R551).
The media worker runs one conversion at a time with a
256 MiB old generation limit and a thirty-second deadline per request, because the first text of an SVG
makes the list of the fonts on Windows (R5674). It discards parser diagnostics,
stops on timeout or cancellation, and starts afresh on demand. The image decoder checks dimensions
and decodes before admission. An undecodable image returns `upload.image_too_large` as for the
pixel limit. File size caps stated in MB use decimal bytes. The original blob is always kept; the display rendition
(`display-image`, long edge ≤ 4 096 px) is what the UI shows. Message projections always
request this raster derivative for images, including SVG. The download action can still
request the original by blob id.

The L08 `read_file` tool reuses these workers for bounded Workspace snapshots. A read
does not import the source as an attachment. Only a metadata-stripped model rendition is
stored for a readable image, with a `tool_result` reference to its step (R322). The next
model request checks conversation history, the image modality and the owner before loading it.

Reconcile each step's `tool_result` references against its argument and result blobs and
both `tool_result_images` (R420) and `native_tool_files` (R3245). Allow in-flight writes to finish. A reference alone grants
no direct blob read, including on desktop. An independent visible owner can still grant
a read of identical bytes. To reuse a rendition, require the exact image association
and reference, matching agent and session, and a current, visible message. Rewinding or
superseding an answer suspends reuse while preserving its history. Release the image
when the message is deleted, its history is purged or the step disappears. Maintenance
also releases images from failed, denied, skipped and cancelled calls. An association
protects the file from collection while a missing reference is being repaired.
One exception: the desktop reads the picture of a finished `browser_screenshot` or `computer` call of a
visible reply, for the row of the call (L23 §9, R4832). A paired device does not.

Guarded `web_fetch` can also request the offline article HTML as an intermediate value for
its bounded plain text and Markdown renderers.

A requested PDF page range can exceed the native model's 100-page cap. The reader validates
the range against the stored page count, combines overlapping selections and returns the
requested text in page order within the worker's output limit of eight million characters.

The Core checks the Office package signature and archive limits again when opening a stored
attachment. This also covers restored rows. DOCX conversion uses Mammoth with external file
access disabled. HTML extraction runs offline with Defuddle and LinkeDOM. Turndown converts
the resulting HTML into Markdown, omitting active elements and embedded images.

For every attached message, use the sender from its `message.created` event for
transcription, including when a device steers a desktop run. Check both the sender and
the current run's initiating principal against conversation and blob access before using
the file or a cached transcript. A legacy message without its event uses the run's
initiating principal. Keep both identities internal (R471, ADR 0047).

A transcription choice supplied with a send is specific to its caller, run, message, ordinal,
verified blob and complete destination model id. The Core retains this permission in memory
after the send commits and consumes it before one provider call. A copied message does not
inherit the permission. A restart, end of the turn or import discards unused permission. Stored
flags may identify an existing transcript for that exact message and destination. If there is
no such derivative, only normal reachability or a fresh choice permits a call. Bridge voice
notes follow §5.11, including when added to a later context.

Attachment text uses the same local token counter and prefix clipping as the L07 assembler.
Run media converters in a dedicated worker. The separate read-only
reconciliation worker returns candidate corrections to the writer for revalidation.

### 5.5 Voice

The Core uses the session writer for synthesized audio and for a recording's transcript (R351).
Match the message, attachment ordinal, blob and audio block before emitting a block update.
Without a recording block the transcript stays a derivative. A failed update rolls back both.
Blob reads recheck the live owner after RPC scope checks. An agent can use only its own
scope, including its conversations and applicable skills. A deleted conversation confers no read.

Prefer the active agent's connected native chat model when it accepts audio input. Otherwise
select the first connected and available specialist with an installed adapter in directory order,
and one that its vendor ends soon only when there is no other. A specialist has no switch (L04 §2.6). Apply the same filters to speech. Recheck selection at dispatch, including
the kill switch and applicable period budgets, and cancel in-flight calls on engagement.
The simulator uses the active agent's model for both dictation and knowledge intake,
including files claimed during agent creation. Synthetic specialist profiles stand in
for installed adapters. Recheck connection status and model availability on each use.
Audio input alone cannot enable speech (R501).

- **Dictation** (composer mic): available when `voice.capabilities.dictation` is true, i.e. the
  speech model of this computer is there (§5.5.1), or a
  connected provider offers a transcription model (L04 profile kind `transcription`; with the
  catalogue of 2 January 2027 Mistral's Voxtral and OpenAI's `gpt-transcribe`, R5937, R5939) or the active agent's model accepts
  audio input (then a one-shot transcription call is made to that model). The Core identifies
  audio-only WebM by its track types after checking the EBML header. The renderer records with
  `MediaRecorder` (Opus/WebM, mono), shows the recording bar, uploads on stop, and
  `voice.transcribe` returns text that is inserted into the draft (as the composer does today).
  Dictation produces text, not an `audio` block. The audio blob is released after transcription.
  Cost goes to the ledger with `purpose = 'transcription'`. Recording stops at 10 min.
  A successful dictation consumes the recording receipt. A failed attempt keeps its existing
  expiry for retry. The server rechecks duration, media type and size from the committed receipt.
  Capture requires an explicit user gesture and permission. Cancellation, failure and leaving
  the composer release the microphone, including a request that resolves after leaving. A retry
  reuses the existing upload when its transcription target is still selected. The composer
  preserves typed text and waits for an explicit send.
  When an agent is selected, attribute dictation to that agent, without assigning it to a
  conversation. When the provider reports no usage, preserve an unknown cost. Reusing a
  consumed receipt must never start another provider call (R509).
- **No transcription path yet:** the microphone stays a button, and never sends a person to another
  page without a word. Its first press opens a small window at the button: what dictation needs,
  "Use on this computer" with the size of the download as the main action, and "Use a provider",
  which opens Settings → Providers → Voice. The window shows the progress. When the model is there
  and the window is still open, the recording starts by itself; a page that was left never starts
  one. On a phone and where the model cannot run, the window says so and has only what works
  (`voice.capabilities.dictation = false`, `needs: 'transcription-model'`). The renderer never
  records audio it cannot send.
- **Speech:** `voice.speak` (from a message's `⋯` "Read aloud", and the agent tool `render` with an
  audio block) calls a provider speech model (L04 kind `speech`), requesting WAV/PCM so the Core can
  compute the waveform (64 peaks) and duration; the result is an `audio` block `{ title,
durationSeconds, waveform, transcript: <spoken text>, blobId }`. Text per call ≤ 4 000 chars.
  `purpose = 'speech'`. If the message changes before speech completes, the Core refuses to
  append stale audio. Audio ownership and the conversation feed change commit alongside the new
  block. With no speech model connected, "Read aloud" uses a voice of the system through
  `speechSynthesis` (R5936): only voices that the browser reports as `localService`, because a
  remote one sends the message to its vendor. It makes no `audio` block and costs nothing. The
  same entry stops it. Without such a voice the entry opens Settings → Providers → Voice.
  Attribute speech to the message's conversation and its lead agent. Preserve the original
  author. The system appends the audio block through the session log. Rebuilding the projection
  reuses the committed bytes without another request or charge (R509).
  Before contacting the speech model, reject deleted conversations and deleted or
  superseded messages with `blob.forbidden`. Recheck at commit so a change during the
  provider call cannot attach speech to an ineligible message (R510).
  Playback uses the local blob and the media element's position and duration. Receiving
  the speech block does not make the media ready. Keep playback disabled until the
  asynchronous read supplies a local object URL, including after a delayed read (R502). The transcript
  remains available as text. A missing or unreadable source disables playback and seeking.
- Commit a speech block with its blob ownership. A transcription updates the existing audio
  block at its assigned index only after checking the original blob id.
- **Uploaded audio files** in messages render as `audio` blocks with the waveform computed in the
  renderer from decoded audio (Web Audio) and sent with the upload as `meta.waveform`. Each of
  64 equal time windows uses the largest absolute sample across channels, capped at one. An
  undecodable track stays attached as a file with no invented duration or waveform. For desktop
  grants of at most 25 MB the composer reads the pending audio as its original principal, checks
  its size against the receipt, and supplies measured peaks by upload id in `sessions.send`.
  Removing the file abandons that read. A failed preview never implies transcription consent.
  Sending waits for the grant and the local measurement attempt to settle, including
  when the picker is slow or decoding fails (R477).
  The Core verifies ownership and audio type. Its worker can measure PCM WAV directly.
  Explicit receipt metadata takes precedence (R409). The transcript
  is filled lazily when transcription is available. The first successful transcription updates
  the corresponding message and ordinal in the transaction that records its derivative.
  Cached reads do not append duplicate log entries. Recording blocks appear in attachment order
  before generated speech. To distinguish identical audio on multiple chips, the Core matches
  each block by this position and its blob id. Recordings retain their attachment reference.
  Generated speech alone needs an additional `audio_block` owner.
- Microphone permission is granted only for the app's own origin (L03 permission handler).

#### 5.5.1 Dictation on this computer

A person with the plan of a CLI has no transcription model, so dictation needs a way without a key
(ADR 0217). `core/speech` runs **Whisper small** of OpenAI (Apache 2.0) with the library that
already runs the search model of the memory (L11 §5.11), in a worker of its own. The recording
never leaves the computer, and the screens say so.

- **Model.** `onnx-community/whisper-small`, revision
  `36050c46d777d46dc4b5f43f6d90574fc38f8732`, weights in 8 bit, seven files, 251.8 MB. Names, sizes
  and SHA-256 are pinned in `speech/model.ts` (read from the repository on 2 January 2027). Word
  errors in Portuguese on FLEURS, from `models.handy.computer/languages/pt` on the same day: small
  7.7 %, base 13.9 %, large-v3-turbo 4.2 % with more than twice the download. Parakeet TDT is
  better (5.0 %, 690 MB) and the library cannot run it.
- **Consent.** Nothing is asked from the network before `voice.downloadModel`, which only the
  computer itself may call. The yes is `voice.modelAccepted` in the kernel meta, so an import or a
  setting cannot give it. `voice.removeModel` takes it back, ends a download and deletes the files.
- **Download.** `model-download` of L03 §5.11, in parts of 8 MiB (`range`, answered with 206 and the
  matching `content-range`). The parts stay in `cache/models/speech-<hash>.part`, so a broken
  download goes on where it stopped: by itself after a minute, doubling to an hour, after the next
  start of Koda, or at once with "Try again". A file whose SHA-256 is wrong is deleted
  (`damaged`), and a full disk says so (`no-space`). The folder gets its name only when every file
  is right. At the start of Koda only the sizes are read; the worker reads every byte before the
  runtime gets it, and files that changed are fetched again. Safe mode fetches nothing.
- **Work.** One recording at a time, at most eight waiting. The time limit is a minute plus three
  times the length of the recording. The worker ends after five minutes without a recording,
  because the model keeps about a gigabyte of memory. It uses half of the processor, at most four
  threads. It has no environment and opens no connection.
- **Sound.** The page decodes its own recording with Web Audio and sends WAV: 16 kHz, mono, 16 bit.
  The Core has no decoder for what a browser records and refuses anything else. A recording of
  nothing gives an empty text, because the model makes words out of silence.
- **Language.** `voice.dictationLanguage`. With `auto` the model finds it, among the 28 languages
  that the settings offer.
- **Which way.** `voice.dictationWith`. A model that a person chose comes first; when it is gone,
  this computer takes over, and never another paid model. `local` never leaves this computer.
  `auto` is this computer once the model is there, and until then the connected model of before.
  Attached recordings, voice notes and knowledge keep the way of §5.4, because the Core cannot
  decode them for the local model.
- **Where it runs.** Wherever `onnxruntime-node` has a build: not on a Mac with an Intel processor
  (`supported: false`).

#### 5.5.2 The microphone of the system

- **macOS** asks once. Electron refuses a recording after a no, but asks nothing while nobody
  answered: the recording starts and holds silence (`web_contents_permission_helper.cc` and
  `system-preferences.md` of Electron, read on 2 January 2027). So the desktop calls
  `voice.allowMicrophone { action: 'ask' }` before it opens the microphone, and main asks with
  `askForMediaAccess`. Koda comes into the list of the system only with that question, and that
  list takes no app by hand: nobody is sent there before Koda asked.
- **Windows** has one switch for all desktop apps and no question.
- The sentence says what happened, each with its next step: refused (the button opens the page of
  the system; macOS wants Koda opened again after the switch), managed by an organisation, no
  microphone, a microphone that another app holds, and a recording that held only silence. In a
  browser or on a phone the permission is the browser's, and the sentence names it.

### 5.6 Artifact tracking

Non-coding CLI sessions use the output folder as their working root, so a build or `npm install`
there must not turn every file into an artifact (work#25). A file in an agent's output folder is
tracked when **all** of these hold:

1. It is a regular file whose type is one of the 9 types (§5.8).
2. It is not ignored: no path component is hidden (starts with `.`; this also excludes the
   `.claude/` and `.agents/` skill folders, L12 §5.6, and VCS dirs `.git`, `.hg`, `.svn`); no
   component is `node_modules`, `dist`, `build`, `target`, `venv`, `__pycache__`; the path is not
   matched by a `.gitignore` or `.kodaignore` inside the output folder; it is not a temp file
   (`~$*`, `*.tmp`, `*.crdownload`, `.~lock.*`).
3. It was written through `create_artifact` or a native write tool (any depth, rule 2 still
   applies), or it sits at depth ≤ 2 (at most two directories between the output folder and the
   file) when found by the CLI-runtime scan, the watcher or a rescan.

**Registration and liveness (R292).** Store the canonical root, its physical identity,
and a Core-authenticated binding to the artifact, agent, root, path and hash. A former
output root requires that proof and a fresh path, identity, denylist and digest check.
The bound value (L03 §5.1) covers the UTF-8 JSON array of artifact id, agent id, root,
root identity, file identity or null, path and content hash, in that order. Private trash uses
the same binding over its own path and retention digest. A missing key cannot authorise access.
For manual tracking, the signed spelling of the current output folder is also accepted.
Only its relative child name is used under the canonical root. Aliases supplied by the caller
are never followed (R426).
Existing rows gain no former-root access on upgrade. Save the bounded search text and
pending version deadline across scans. A list page may report `liveUpdates` to distinguish
an active watcher from fallback scans. Mirror rows record their host and mirror session,
reserve a synthetic display path and keep the remote blob identifier separate from the
local blob. They never authorize local file access. The DTO may set `onHost` for content
that still needs fetching, and it names the host of a mirror row (`hostId`). A host keeps its own
files, so here a person reads such a file or saves a copy: rename, reveal, delete, restore and
"open in another app" are not offered, and no thumbnail is made before the file is opened.

**Mirrored host sessions** (R29, R4909, L24b §5.16): an artifact a host run creates is registered on
the desktop from the mirrored session event that announces it (an `artifact` block), with origin the
conversation of the mirror and `author = 'agent'`. The block has only the id, so the event carries
`artifacts` beside it: the name, summary, version, size and digest of each file that it shows, as
they are when the host sends the page. The type comes from the ending of the name, because nobody
here has seen the bytes. The version blob is fetched lazily with `hostlink.blobs.read` the first
time its content is read, and the row shows "on host" until then. While the host is offline the
content query fails with `host.offline` (L24b, reconnect before retrying, R302), and a file that has
no copy there (above 50 MB, or pruned) fails with `artifact.no_version_copy`. The artifact id in the
event is accepted only when it is new or already belongs to that host and that agent: an agent keeps
one folder over all of its sessions, so a later session may show a newer version of the same file. A
host that names a local artifact, or another host's, or a name that is no file name, has the whole
page rejected and the mirror detached by L24b §5.16's id rule (edge3#5), and no artifact row
changes. An older page never puts an older version over a newer one. A file that the host has no row
for any more leaves its card without a file, which the card says.
**Host runs: uploads and artifacts (R62, R70 4).** Attachments of a message that starts a host run
travel as blob ids in the run bundle and are read by the host with `home.blobs.read` (L24b §5.19)
while linked; for automations installed on a host, the payload blob and any attachment the
automation's prompt references are copied into the install, so a run fired while this computer is
off has them. Artifacts a host-fired run creates are registered at sync exactly as above (mirror
session event, lazy fetch, "on host" until read), and their sizes count in the host's storage, not
the agent's local quota (L10 §5.12). A dictation or speech request from a mirror conversation runs
on the desktop (the provider credential is here).

**External-instruction runs** (core5#5, L09 §5.6.1). Their files live in
`<outputDir>/external/<cnv_id>/` and are registered by the rules above with origin that
conversation when that conversation's run wrote them; a file in that folder not written by that
conversation's run (one the owner moved or copied there) has no origin, as any file the user
places; they are the agent's artifacts like any other (Artifacts section, quota). A file the
owner wants such a run to send to an outside sender is moved or copied into that folder; the run
cannot read the rest of the output folder.

Every other file counts only as untracked bytes (L10 §5.7). `artifacts.track` lets the user track
one skipped file explicitly (rules 1 and 2 still apply). Files in extra folders are not artifacts.

**Cap.** At most 5 000 `present` artifacts per agent. Registering one more stops tracking the
least recently updated artifact: its row and version blob refs are deleted, the file stays on disk
as untracked bytes, and `artifact.deleted { reason: 'untracked' }` is emitted. `artifacts.track` follows the same rule.
An unchanged file removed by the cap stays untracked across rescans and restarts. Save a SHA-256
of the canonical path and a SHA-256 of the file key, size and modification time with the eviction
in the same transaction. A successful scan clears obsolete markers when the file changes or
leaves the tree. Explicit tracking and native writes bypass and remove the marker. The marker
never grants access to the path.

For native writes the writer reserves and accounts for the live bytes, then releases the
reservation before registration. Registration of a new file first refreshes the measurement
from disk. Registration only adds the retained versions to the measured live file.

**Local CLI attribution (R3182).** Observe the paths changed in each L09 turn
inventory. Recheck file identity, size and version at scan time. Only a matching
version under the effective output root can receive that run's origin and taint.
A coding worktree can produce files outside the catalog. For an external run,
scan its conversation directory only, keeping the usual depth limit measured
from the agent output folder. Preserve other conversations' rows and tracking
choices. Defer passive scans while inventories overlap. Reconcile their
observations on the last completion. A version observed by more than one
run in the same scope has no proven author. An owner turn placing a file in
an external conversation folder confers no origin. Then resume passive scans.

Registration (`create_artifact`, write tools, CLI-runtime scan after each run, watcher, rescan):

1. Stat, sniff type (§5.8), apply the rules above, hash.
2. Existing `present` row with the same path: if the hash changed, new version (at most one per
   artifact per 60 s for changes found by the watcher or a scan, §5.7).
3. Else, a `missing` row: matched by `file_key` only when it went `missing` inside the 5 s move
   window of §5.7 (file systems reuse inode numbers, so an older `file_key` match is ignored);
   otherwise by `content_hash` only. A match gets its path updated and becomes `present`.
4. Else, new row: origin from the run (task wins over conversation; label from the task key or the
   conversation's display name at that time), or none for files placed by the user.
   A native move can attribute new files and versions only at its destination or under
   the moved directory. Reconcile other discoveries as external changes with no run
   for that version. Preserve the artifact's original origin. Deleting a file or moving
   it out of the output tree attributes no other file to the run (R536).
   **Taint mark** (agents-data #2, L09 §5.15 effect 5). When the CLI-runtime scan after a run
   attributes a new or changed file to that run (`run_id` set at registration) and the run is
   tainted, L14 records the file through L09's marking port (`Taint.markFile(realpath, sha256,
runId, hostId?)`, L09 §3.2) in the same pass, as Koda's file tools do for native writes. So a file an
   agent CLI wrote after reading untrusted content carries the same `tainted_files` mark (L13 §5.2
   step 5).
5. Version: a file ≤ 50 MB is copied into a blob (dedupe) and an `artifact_versions` row added;
   a larger file gets a version row with `blob_id` NULL (no copy, so it cannot be restored).
   `author` is `agent` when written by a tool/run, `external` when found by the watcher, `user`
   for rename or restore. Up to 20 versions and 500 MB of version blobs per artifact; the oldest
   beyond those are dropped (version 1 is kept while under the byte cap). A version blob whose only
   reference was a version dropped by either cap is deleted by the same pass, without L02 §5.6's
   24 h grace (the exception L02 §5.6 states for `artifact_version` refs released by pruning). The
   copy is skipped, with `blob_id` NULL, when `storage.assertQuota` (L02 §5.12) refuses its bytes;
   the version row still records size and hash.

Readers and writers use the same portable basename checks. A normal path must be relative to
the effective run output and each opened file must be a regular single-link leaf. Recheck its
identity, the physical path and instruction review before accepting the read. The former folder
exception also requires a matching registration proof, the original directory identity and the
registered file identity. The identity check also applies to temporary downloads, deletion and replacing a file
on restore. On filesystems without a stable file key a move must match the file hash.
A former folder requires a stable directory identity and any existing file must still
have its registered file key.

### 5.7 Reconciliation outside Koda

- **Lifecycle (R467):** After creating the output directory for a committed agent, start
  watching its effective signed location. Switch watches after a committed output change.
  Recover a missing watch when listing an active agent. Safe mode starts no watches.
- **Missing mount (R468):** A missing signed directory can identify rows for reconciliation
  only. Keep former roots visible, retry the current folder after ten minutes and reattach
  matching files when it returns. A failed permission check is not evidence of absence.
  The retry deadline starts discovery. Observe reattachment at the committed catalog change
  after the output accounting worker has finished, preserving the artifact ID and version (R515).
  For a drive absent at startup, disconnect the test drive between a complete shutdown and
  the next boot. Wait for the native watcher to close before moving a directory on Windows.
  Reconnect while the Core is live and verify the same automatic recovery (R530).
  After unlocking, wait for the existing L03 §5.14 verification pass before refreshing
  the active roots. Ignore obsolete unlock completions and stop callbacks at shutdown.
- **Native moves (R469):** Reconcile a moved file and its destination together, including
  explicit destinations below the discovery depth. A matching source keeps its identity,
  origin and versions. Replacing an existing tracked target keeps the target's identity and
  history. Preserve any pending external version and append a separate agent version, even
  when the bytes match. A later outside edit starts a new window (R535).
- **Runtime errors (R470):** Close a failed watcher and reconcile within one minute.
  Continue on the ten-minute degraded schedule until a watch can be installed.
  If inspecting the root fails at startup or during a retry, preserve the catalog and
  retry in ten minutes without requiring a gallery visit. A folder change, deactivation
  or shutdown cancels retries for the previous watch (R537).
- **Watcher:** `fs.watch` recursive on each agent's output folder (Node 24 supports recursive
  watching on macOS, Windows and Linux), events debounced 500 ms per path; events under ignored
  paths (§5.6 rule 2) are dropped before any stat or hash.
- **Version rate** (agents-data #6). A change found by the watcher or a scan records at most one
  version per artifact per 60 s: the first change in a window opens it; later changes inside the
  window update `size_bytes`, `content_hash` and `mtime_ms` only (a `size + mtime` stat, hashed
  once when the window closes), and the version is taken from the file's state when the window
  closes. Tool writes (`create_artifact`, native write tools) keep one version per call. A file
  rewritten every second for an hour therefore yields at most 60 versions, of which at most 20
  stay, and their dropped blobs are deleted at once (§5.6 step 5). When the watcher cannot start or fails
  (for example the Linux inotify watch limit, `ENOSPC`), the folder falls back to scans every
  10 min and the Artifacts section says live updates are off.
  The first observation retains its version number while a window is pending. Closing the
  window replaces that copy only if the bytes changed. An unchanged final digest closes the
  window without adding a version. Manual scans also close overdue windows after restart.
- **Scans:** full scan at boot, every 6 h, on `artifacts.rescan`, and when the Artifacts section opens
  if the last scan is older than 10 min. Scans compare `size + mtime` first and hash only on change.
  An unavailable mount hides only the current folder's rows. Retry the watch and scan every
  10 min until the folder returns. Permission failures cannot establish that a file is missing.
- **Moves:** a disappearance followed within 5 s by an appearance with the same `file_key` (or same
  hash when the filesystem has no stable id) is a move; inside the folder the row keeps its id and
  versions. A move out of the folder becomes `missing`.
- **Deletes outside Koda:** `missing`; if the file reappears within 30 days it is reattached (by
  §5.6 step 3: `file_key` only inside the 5 s move window, otherwise the same `content_hash`);
  after 30 days the row is purged.
- **Output folder changed** (L10 §5.5): the old folder's watcher stops; artifacts there stay
  `present` with their old paths and are rescanned on demand; new files in the old folder are no
  longer tracked. They can still be opened and revealed (§5.10).

### 5.8 Type, source and preview converters

| `type`     | Extensions (sniffed MIME confirms)                                                                                                                                             | `source`  | `kind` (coarse) | Converter → `ArtifactContent`                                                                                                                                                                                                                                      |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `sheet`    | xlsx, xlsm, xls → microsoft; csv, tsv, ods → plain; gsheet → google                                                                                                            | as listed | `sheet`         | xlsx/xlsm via `exceljs`: ≤ 10 sheets, ≤ 1 000 rows × 50 cols each, numbers kept as numbers, `formats` from number formats (`%` → percent; currency symbol or `[$` → currency; `0`/`#,##0` → integer); csv/tsv via `papaparse`; xls and ods: `null` (Download only) |
| `pdf`      | pdf                                                                                                                                                                            | plain     | `document`      | `unpdf` text per page → `p` blocks (lines grouped into paragraphs), ≤ 200 pages                                                                                                                                                                                    |
| `document` | docx → microsoft; odt, rtf → plain; gdoc → google                                                                                                                              |           | `document`      | docx: `mammoth` → HTML → blocks (`h1`, `h2` for h2–h6, `p`, `list`, `table`), pages split at explicit page breaks or every 3 000 chars; odt via `officeparser` → `p` blocks; rtf: `null`                                                                           |
| `markdown` | md, markdown, mdx                                                                                                                                                              | plain     | `document`      | raw text ≤ 1 MB                                                                                                                                                                                                                                                    |
| `slides`   | pptx → microsoft; odp → plain; gslides → google                                                                                                                                |           | `slides`        | pptx: unzip + parse slide XML: title placeholder → `title`, body paragraphs → `bullets`, ≤ 200 slides; odp: `null`                                                                                                                                                 |
| `code`     | ts, tsx, js, jsx, mjs, py, rb, go, rs, java, kt, swift, c, h, cpp, cs, php, sh, sql, json, yaml, yml, toml, xml, css, scss, txt, … (list in `src/core/artifacts/languages.ts`) | plain     | `code`          | `{ language, code }`, ≤ 512 KB / 10 000 lines (truncated, flag `truncated`)                                                                                                                                                                                        |
| `page`     | html, htm                                                                                                                                                                      | plain     | `page`          | `{ url: <file name>, title: <title>, blocks }` from `defuddle` text (thumbnail and fallback) + live frame (§5.9)                                                                                                                                                   |
| `image`    | png, jpg, jpeg, gif, webp, avif, svg, heic                                                                                                                                     | plain     | `image`         | `{ width, height, transparent, hue, src }`: `src` = `display-image` URL; `hue` = dominant hue 0–360 of the rendition (tint while loading); svg rasterised by `sharp` with external references disabled                                                             |
| `chart`    | `*.chart.json` (Koda chart spec written by `create_artifact` type `chart`)                                                                                                     | plain     | `image`         | validated `{ title?, labels (≤ 200), series (≤ 12, values numbers) }` → `{ labels, series }`                                                                                                                                                                       |

For Office containers, validate the bounded ZIP and compare its internal document MIME with
the extension. Before replacing a file, validate the staged bytes. Repeat package checks on
registration, preview and Open. A generic ZIP header cannot authorize a workbook or document.
Spreadsheet previews use stored values without running macros or evaluating formulas.

Google shortcut files (`.gdoc`, `.gsheet`, `.gslides`) hold only a URL: their content is `null`
and "Open" opens that URL in the browser.
Converters run in the isolated artifact preview worker with a 10 s timeout and a 50 MB input cap.
The packaged Core and CLI resolve the same worker entry from the main output directory.
It has a 256 MiB old-generation budget, no inherited environment and no forwarded document logs.
The Core validates every preview against the content schema. With either limit exceeded,
the result is `null` and the viewer shows its "can't preview" state with Download.
Results are cached per `(artifact, version, purpose)`; `thumbnail` returns the trimmed variant (first
page, first 30 rows × 12 columns, first slide, first 40 lines).

### 5.9 HTML pages in opaque-origin frames

`artifacts.frameUrl` returns `koda-artifact://<token>/<entry>` where `token` (128-bit random) maps
for 10 minutes to the artifact version's directory snapshot. **The snapshot** is the entry file's
version blob (the `version` requested, else the current one) plus the files currently on disk under
the entry file's directory that pass §5.6 rule 2 (not hidden, not ignored, not temp), at most 2 000
files, listed when the token is minted; `version` selects the entry file only, the other files are
read as they are on disk at mint time and served from that list only. For an entry file directly
in the output folder the snapshot excludes `external/` (L09 §5.6.1), so a page cannot load what
external senders' conversations hold. The protocol handler (registered by main, L03) serves only
files of that list (no `..`, realpath checked). At mint, copy through verified file handles.
The Core shares 32 MiB across snapshots for files up to 512 KiB. Larger files and overflow
share one private descriptor per snapshot. Create it exclusively in
`cache/artifact-frames/`, unlink before writing, reserve the disk bytes and release them at
expiry or shutdown. A failure to unlink fails the mint before writing. Service requires the
issuing window client and a still-readable artifact. Only the selected entry may be the
initial document (R278, ADR 0039). On port loss, the renderer discards reusable
grants from the previous client before a new page can mount. A Core restart
invalidates the snapshots even when the same data directory reopens (R517).
Each open viewer keeps its loaded document and local state through expiry, gallery
updates and reconnection to the same profile. The Core still refuses further reads using
an expired grant. Selecting a new page or version changes the query key. Refresh requests
another snapshot for that viewer alone. At every mount, even with another viewer open,
discard URLs requested at least ten minutes ago (R473, R474, R518, ADR 0050).
Main asks the Core for base64 chunks of at most
256 KiB at a nonnegative byte offset, starting at zero. Each reply includes the MIME type and total
byte size. An unknown or expired token returns null. Only `blobs.resolve` can return a private blob
path to main. Its public URL uses `?d=` for display derivatives and readers also accept the
`?derivative=` spelling. The response has these headers:

```
Content-Security-Policy: default-src 'none'; script-src 'unsafe-inline' koda-artifact:;
  style-src 'unsafe-inline' koda-artifact:; img-src koda-artifact: data: blob:;
  font-src koda-artifact: data:; media-src koda-artifact: data: blob:; connect-src 'none';
  frame-src 'none'; form-action 'none'; base-uri 'none'
X-Content-Type-Options: nosniff
```

The viewer embeds it as `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer">` — no
`allow-same-origin`, `allow-top-navigation`, `allow-popups` or `allow-forms` — so the page has an
opaque origin, cannot reach the network, the app, cookies or storage, and cannot navigate the
window (finding 16). Because CSP does not govern WebRTC or DNS hints, the `koda-artifact:` handler
prepends L03 §5.10's frame bootstrap (exported beside `ARTIFACT_CSP`) to every HTML entry it serves,
and the device document below carries the same bootstrap first; L03 §5.8's renderer-session rows
(no proxy reachable, no non-proxied UDP) cover the frame as well (storage-secrets #7). Thumbnails
never run the page; they use the extracted blocks.

`SandboxFrame` accepts the desktop frame schemes only. Artifacts have no message
bridge. `SrcdocFrame` reads a device document in chunks of up to 256 KiB, decodes
UTF-8 across chunks, and rejects empty reads, inconsistent lengths or oversized
documents. It prepends the shared policy and ensures the bootstrap runs first.
Switching the visible blob drops the previous document and ignores late replies.
An MCP App uses the same opaque frame with an explicit host bridge (L15 §5.13).
Only JSON messages up to 256 KiB from that exact window with origin `null` and
the matching frame token can reach the host. The bridge drops a tool request
unless its host supplies a fresh one-use gesture.

**On devices** (residual round 5 #8; L24 §5.12, L30 §5.13). A device has no `koda-artifact:`
protocol, so `artifacts.content { purpose: 'viewer' }` for a `page` artifact and a `device:`
principal returns one self-contained HTML document, `{ kind: 'page', blobId, omitted: string[] }`,
built by the Core from the version's directory snapshot and read with `blobs.read`; the PWA
renders it in the opaque-origin frame of `frame.html` (L24 §5.12) with `ARTIFACT_CSP` as a meta
element (L30 §5.13). The document is the entry file with the files it references by relative path inside the
snapshot inlined: stylesheets (`<link rel="stylesheet">`, CSS `@import`) as `<style>`, scripts
(`<script src>`) as inline scripts, and images, fonts and media referenced from HTML attributes
or CSS `url()` as `data:` URIs. Limits: 10 MB for the whole document, 5 MB per inlined file;
a file over a limit, a reference outside the snapshot, and any URL the page builds at run time
(scripts' `fetch`, dynamic `src`) are not inlined: they are listed in `omitted` and the viewer
shows "Some files of this page open only on your computer". Inlining runs once per version and
the result is cached as a derivative (`page-inline`, §2). Key that derivative by artifact
and version in addition to the source blob. Identical HTML in two folders can have
different siblings. Keep the omissions with the result. A read requires the original
version to still own the entry and the caller to still have access to its agent (R317).

For `srcset` on a device, process each image candidate through the same snapshot rules.
Keep existing `data:` URLs, including internal commas. Inline eligible local siblings,
report missing or disallowed candidates in `omitted`, and preserve order and descriptors
for the browser. Follow the [HTML candidate boundaries](https://html.spec.whatwg.org/multipage/images.html#parse-a-srcset-attribute)
(R475).

The Core sends only the entry and a private request channel to the
preview worker. The worker asks for relative paths, never for the output folder.
Refuse parent components, unsupported media, cyclic imports and oversized assets.
Keep the script text without running it. Record literal dynamic references where
detectable and report computed loads as `[dynamic]`. This static pass cannot enumerate
all URLs a program could construct. The sandbox blocks runtime network access.

### 5.10 Open, reveal, rename, delete

Exercise both commands through the desktop router on one tracked PNG. Check
the verified path delivered to each distinct host method. Headless contract
tests cover the refusals separately. The OS launching an external application
remains a real-device check (R547).

- `open` / `reveal`: the Core verifies the path is still inside the agent's output folder, an
  extra folder, or the folder the artifact was registered in when that folder's realpath is
  unchanged and not denylisted (an output folder the agent used before, §5.7), and that the file's
  hash matches the row (else `artifact.path_forbidden` or rescans). `reveal` then asks main for
  `os.showItemInFolder`. **`open`** asks main for `os.openPath` (L01 §3.6) only when the
  artifact's type is `sheet`, `pdf`, `document`, `slides`, `image` (not `svg`), `chart` or `markdown`, or its
  extension is `txt`, `csv`, `tsv`, `json`, `yaml`, `yml`, `toml` or `xml`, **and** the file has
  no shebang and its sniffed MIME is not an executable one (§5.2). Every other file — any other
  `code` artifact (`.js`, `.py`, `.rb`, `.php`, `.sh`, `.ps1` …, which the OS may run by file
  association, for example Windows Script Host for `.js`), and anything with a shebang or an
  executable MIME — is revealed in its folder instead (`os.showItemInFolder`); the viewer still
  shows the code. For Office Open XML the declared main part must exist. Reject contradictory
  declarations and a plain spreadsheet package that contains a VBA project. Preview XLSM files
  as static data. Before opening one in the external application, ask for native confirmation
  and verify the file identity, package and digest again. The user can still reveal the file in its
  folder or cancel (R310). The test reads the artifact row and the file's first bytes, not
  `message_attachments.flags`, which artifacts do not have. A **`page`** opens in the browser only
  after L03's link confirmation, with the line "This page runs outside Koda, with network access"
  (native keys `artifact.confirm.page.title` and `artifact.confirm.page.detail`). Inside
  Koda it stays in the frame of §5.9. Native open and trash operations acknowledge success
  only after the OS accepts the request. Rejected promises and a nonempty native open error
  produce `artifact.path_forbidden` without exposing a path or a system error message.
- A download with no saved version bytes can use the verified current file only. The desktop
  receives a save dialog with `artifact.save.title`. A remote download uses a temporary reference bound to the actor,
  artifact, version and content hash. It grants no historical restore capability.
  After the native dialog, recheck the caller's access. Copy the selected blob or the verified
  current file into a private temporary file beside the destination. Recheck the source, its
  length and SHA-256, the destination and its parent, and the grant before atomic replacement.
  On cancellation return `export.cancelled`. On a mismatch discard only the temporary file (R349).
- `rename`: new basename validated (1–255 bytes UTF-8, no path separators, no control chars, no
  trailing dot or space, not a Windows reserved name), renamed in place; `artifact.name_taken` if the
  target exists.
- `delete`: files go to the OS trash (`shell.trashItem` via main). On a headless Core, where there
  is no OS trash, they are moved to the data dir's `trash/artifacts/<art_id>/` (L02 §5.1), kept 30
  days to match the restore window below, then removed by L02's daily retention job (L02 §5.7);
  "Delete everything" removes the directory (L02 §5.11);
  an agent deletion (L10 §5.4) may move a file only while the owner is deleting, with an
  authenticated location and matching root, file identity and digest. Leave unrelated or
  uncertain files in place and report a warning. The final transaction releases the version
  references and publishes removals for search. On a headless Core a private receipt binds
  the discard time, artifact, agent, directory, file identity and content digest. After the
  agent row is gone, daily retention removes only a verified copy at least 30 days after its
  recorded discard time. An invalid receipt or a replacement file prevents cleanup of that
  copy. Warn and preserve it without blocking unrelated expiration or reporting failure after
  a verified version has already been restored.
  For an ordinary delete the rows become `deleted`, storage drops by their size and the response returns `freedBytes` for the
  confirmation toast.
- `restore` (Undo, and any time within 30 days): writes the last version blob back to the original
  path; when that version has no blob (over the 50 MB cap) and the file is in the data dir's
  `trash/artifacts/<art_id>/` (headless Core), it moves that file back instead. It fails
  `artifact.restore_conflict` if a different file is at the path, and `artifact.no_version_copy`
  when neither copy exists; on the desktop that error's message says the file may still be in the
  OS trash. Row `present`.

### 5.11 Bridge attachments (work4#7, R80)

Files that reach an agent through a chat bridge (Telegram, Discord, WhatsApp; L18 §5.14) and files
it sends back:

- **Inbound.** The bridge downloads each attachment through the vendor API and stores it as an
  upload of the bound agent: MIME detection of §5.2, the limits of §5.3 (a file over them is not
  downloaded past the limit and is replaced by a notice naming it), storage counted on the bound
  agent's quota (L10 §5.7; at `full` the file is replaced by the notice), retention as any upload
  attached to a message. The upload is attached to the sender's user message as untrusted content
  (third-party file) and adapted per model by §5.4.
- **Voice notes.** Transcribed only when the account's opt-in is on: "Transcribe voice notes (audio
  is sent to <provider>)", a per-account switch (`bridge_settings.transcribe_voice`, L18 §2.3)
  set only at `local-desktop`, which names the transcription provider chosen as for dictation
  (§5.5) and records `transcribe_ack_at` and `transcribe_model`. When another model is configured
  later, the yes does not cover it: notes stay untranscribed until the person agrees again (R4306). With it on, each note is a transcription call with
  `purpose = 'transcription'` charged to the bound agent (L21) after the agent-day budget check
  (L09 §5.13; over budget the note is attached untranscribed with the notice); the transcript is
  attached as untrusted text inside delimiters with the audio kept. With it off, or with no
  transcription path (`bridge.transcription_unavailable` when the user tries to turn it on), the
  note is attached as audio with the notice key `bridge.voice_not_transcribed` and §5.4 decides
  how the model receives it.
- **Outbound.** Files the agent's reply sends are decided by L09 §5.6.4 (pre-authorised for files
  the same run created; any other file asks) and sent within the vendor's size limit; the bridge
  reads them from the blob store, never from a path the model names.

The bridge supplies the trusted conversation and agent binding, an abortable download stream
and a callback that inserts the user message. Each file holds quota during download. The message,
its file references and quota deltas commit together. A failed download releases the reservation
and yields a notice. Voice opt-in and budget are checked again immediately before transcription.
The opt-in must still name the configured transcription model. The bridge supplies the account
settings and credentials at the call boundary, never in message metadata.

## 6. Failure and recovery

| Failure                               | Behaviour                                                | User sees                                              |
| ------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------ |
| Upload interrupted                    | `append` resumes from `received`; expires after 1 h      | composer chip with Retry                               |
| Hash mismatch on commit               | upload discarded                                         | `upload.hash_mismatch`; Retry                          |
| Image too large / undecodable         | refused at upload                                        | chip error with the code's message                     |
| Transcription fails                   | `voice.transcribe` error; audio blob kept 24 h for retry | inline error under the recording bar with Retry        |
| No microphone, refused or in use      | nothing is recorded (§5.5.2)                             | its own sentence, and the next step                    |
| The speech model does not arrive      | the parts stay, and it is tried again (§5.5.1)           | the reason, with "Try again"                           |
| Converter timeout or crash            | `null` content; worker restarted                         | "Can't preview" with Download                          |
| Watcher error or overflow             | full scan scheduled within 1 min                         | nothing                                                |
| Watcher cannot start (`ENOSPC`)       | scans every 10 min instead                               | "Live updates off" note in the Artifacts section       |
| Artifact cap reached                  | least recently updated artifact untracked (§5.6)         | nothing; the file stays in the folder                  |
| Output folder unavailable (unmounted) | artifacts `missing`; reattached when it returns          | artifacts hidden; Storage shows the folder error (L10) |
| Trash unavailable                     | file left in place; delete reported partial              | toast with "Reveal"                                    |
| Crash between blob write and row      | orphan file swept by L02's weekly sweep                  | nothing                                                |

## 7. Security

- **Rendered content (finding 16):** HTML artifacts only in the sandboxed opaque-origin frame of
  §5.9 on the desktop, and on devices in the opaque-origin frame of §5.9 "On devices",
  with the residual L24 §7 states; "Open" outside Koda only after a confirmation (§5.10). Images reach the desktop renderer
  only through `koda-blob://` / `koda-artifact://` tokens bound to the visible owner and reach
  devices only as bytes over the authenticated `/rpc` channel (L24); SVG is rasterised, never
  inlined.
- **Path safety:** `uploads.fromPaths` accepts only grant tokens that main issued for files the user
  chose or dropped (via `webUtils.getPathForFile`), so the renderer cannot make the Core read an
  arbitrary path. Artifact operations re-check realpath against the agent's folders at use time.
- **Parsing hostile files** happens in workers with timeouts and heap caps; `sharp` runs with
  `limitInputPixels` = 50 MP; zip-based formats are read with entry and ratio limits (≤ 2 000
  entries, ratio ≤ 100).
- **Executables** are never run or auto-opened, and "Open" never hands a script or any file the OS
  may execute by association to the OS handler: only the document types and extensions listed in
  §5.10 are opened, the rest are revealed.
- **Privacy:** EXIF (including GPS) is stripped from images sent to models; dictation audio stays on
  this computer, or goes only to the provider the user connected, and is deleted after
  transcription. The download of the speech model tells its host nothing but the name of the file.
- Blobs and artifacts are plaintext at rest (declared in L03).

## 8. Performance

| Operation                                  | Budget                      | Technique                                    |
| ------------------------------------------ | --------------------------- | -------------------------------------------- |
| Attach a 20 MB file from disk              | ≤ 300 ms to `UploadRef`     | streamed hash + rename, no extra copy        |
| Model image derivative                     | ≤ 400 ms for a 12 MP photo  | `sharp` in a worker, cached                  |
| Thumbnail content                          | ≤ 150 ms cached, ≤ 2 s cold | trimmed converter output, cached per version |
| Artifact list of 2 000                     | ≤ 30 ms per page            | index (`agent_id`, `state`, `updated_at`)    |
| Watcher event to list update               | ≤ 1 s                       | debounce 500 ms + change feed                |
| Weekly ref reconciliation of 100 000 blobs | off the Core thread         | worker with batched queries                  |

## 9. UI mapping

The viewer queries the current record on every surface, including links opened outside a loaded page. It shows missing files explicitly, offers earlier snapshots for download or restoration and sends deletion undo to the Core. New file requests open an editable message in the agent conversation (R363).

| Screen / type                                                                               | Fed by                                                                           | UI change required                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Composer attachments (`filesToAttachments`, object URLs)                                    | `uploads.fromPaths` (desktop), `uploads.begin/append/commit` (remote)            | chips show upload progress and errors; `MessageAttachment.url` becomes a `koda-blob://` URL; warning "This model can't see images/PDFs; they will be sent as text" when §5.4 degrades, and "This model can't hear audio; it gets the file name only" with "Transcribe with {provider}" when an audio attachment falls to the placeholder because the transcription model is not reachable (§5.4) |
| Voice button and recording bar                                                              | `voice.capabilities`, `voice.transcribe`, `voice.setup`, `voice.allowMicrophone` | a press opens the window of §5.5 while `dictation` is false; the simulated envelope is replaced by real input levels                                                                                                                                                                                                                                                                             |
| `AudioBlock`                                                                                | `audio` block with `blobId`                                                      | plays the blob instead of a timer                                                                                                                                                                                                                                                                                                                                                                |
| "Read aloud" (new, message `⋯`)                                                             | `voice.speak`                                                                    | a voice of the system when `speech` is false                                                                                                                                                                                                                                                                                                                                                     |
| "Made here" in the panel of a conversation, and the count on the button of the closed panel | `artifacts.ofConversation`                                                       | miniatures newest first, four until "View all"; a press opens the viewer, which browses the list; the section is not there while it is empty                                                                                                                                                                                                                                                     |
| Artifacts section, toolbar, bulk delete                                                     | `artifacts.list`, `delete`, `restore`, `track`                                   | list paged; `queryArtifacts` refines the loaded page; Undo calls `restore`; "Live updates off" note when the watcher fell back to scans                                                                                                                                                                                                                                                          |
| Remote client (PWA) images, attachments, downloads                                          | `blobs.read` (L24) through the L30 resolver                                      | `koda-blob://` sources resolved to object URLs; a `page` artifact renders in L30's opaque-origin frame (L24 §5.12, L30 §5.13) from the single inlined document of §5.9 (entry file plus the snapshot files it references, within the limits; the rest listed as "open on your computer")                                                                                                         |
| Thumbnails (`ArtifactThumbnail`) and viewer                                                 | `artifacts.content { purpose }`                                                  | `image` content gains `src`; `ImageView`/`ImageArt` draw the real image and use `hue` only as a placeholder tint                                                                                                                                                                                                                                                                                 |
| `WebPageView`                                                                               | `artifacts.frameUrl`                                                             | renders the sandboxed iframe inside the browser frame; blocks remain the fallback                                                                                                                                                                                                                                                                                                                |
| `PdfView`                                                                                   | `pdf` content                                                                    | — (page images via pdf.js are a later improvement, not required)                                                                                                                                                                                                                                                                                                                                 |
| Viewer actions: open, reveal, download, rename, delete, open in conversation/task           | commands in §3.3; `originPath`                                                   | —                                                                                                                                                                                                                                                                                                                                                                                                |
| `artifact` chat block                                                                       | `artifacts.get`                                                                  | —                                                                                                                                                                                                                                                                                                                                                                                                |
| Storage section artifacts number                                                            | L10 §5.7                                                                         | —                                                                                                                                                                                                                                                                                                                                                                                                |

`Artifact` keeps its fields; the view adds `currentVersion` and `versions` count.

The desktop composer keeps a draft and its selected files when a local command cannot run
with attachments. Removing a chip releases only that file's temporary receipt. After sending
an attachment without text, the live transcript and the reloaded conversation open the same
file through its message owner. The Electron tests exercise both locales, a model change and
the ownership transition with a disposable profile. The checks read only receipt and reference
counts from that profile.

## 10. Acceptance criteria

All criteria run in the `node` Vitest project on `linux-ci` unless tagged otherwise (core#42).

1. Uploading the same file twice and sending it in two messages stores one blob with two
   `attachment` refs; deleting both conversations and advancing the fake clock 24 h lets L02's GC
   delete the file.
2. `blobs.reconcile` inserts a missing ref for a live artifact version and deletes a ref whose
   message no longer exists.
3. A PNG renamed to `.pdf` is detected as `image/png` and flagged `extension_mismatch`.
4. A 101 MB file, an 11th attachment and a 60 MP image are refused with the listed codes.
5. `uploads.fromPaths` with a forged or reused grant token returns `upload.grant_invalid`.
6. For a model without vision, an image attachment reaches the fake provider as the text
   placeholder; with vision, as a JPEG ≤ 2 048 px with no EXIF.
7. A 300-page PDF is sent as extracted text (not natively) to a model whose profile allows 100
   pages; `read_attachment { pages }` returns later pages.
8. With no transcription model, no audio-input model and no speech model on this computer,
   `voice.capabilities.dictation` is false and `needs` contains `transcription-model`;
   with a fake transcription provider, `voice.transcribe` returns its text and records a ledger row
   with `purpose = 'transcription'`.
9. `voice.speak` produces an `audio` block with 64 waveform peaks and the right duration from a fake
   WAV.
10. `create_artifact` registers an artifact with origin = the run's task when the run belongs to a
    task, else its conversation.
11. Editing the file outside Koda creates version n+1 with `author = external` within 2 s
    (`linux-ci`, `macos-ci`, `windows-ci`: watch semantics differ per OS).
12. Moving the file to a subfolder keeps the artifact id; moving it outside the folder makes it
    `missing`; moving it back within 30 days restores it (`linux-ci`, `macos-ci`, `windows-ci`:
    file identity differs per OS).
13. Each of the 9 types produces the expected `ArtifactContent` shape from a fixture file; an
    oversized or corrupt fixture returns `null` within 10 s.
14. A page artifact loads in an iframe whose document cannot `fetch` any URL, read `parent`, or
    navigate the top window (Electron e2e, `linux-ci` under xvfb).
15. `koda-artifact://` refuses `../` paths and expired tokens.
16. Deleting artifacts moves files to the trash (headless `trash/artifacts/<art_id>/` in CI; the OS trash
    through main is `manual`), returns `freedBytes` equal to their sizes, lowers agent storage by
    that amount, and `restore` puts them back.
17. With the workspace limit reached, an upload fails with `upload.quota` and `create_artifact`
    with `storage.workspace_full`.
18. `open` on a file whose hash no longer matches the row triggers a rescan instead of opening.
19. A scan of an output folder holding `node_modules/` with 10 000 `.js` files, `dist/`, a folder
    listed in `.gitignore` and a `.md` file at depth 3 creates no artifact; `create_artifact` of a
    `.md` at depth 4 is tracked; `artifacts.track` on the depth-3 file tracks it.
20. Registering the 5 001st artifact of an agent untracks the least recently updated one: its row
    and version refs are gone, the file is still on disk, and `artifact.deleted { reason:
'untracked' }` is persisted.
21. A 60 MB tracked file gets a version row with `blob_id` NULL; `restoreVersion` of it returns
    `artifact.no_version_copy`.
22. For a `device:` principal, `artifacts.frameUrl` returns `rpc.forbidden`, `artifacts.download`
    returns `{ blobId }`, and an image's `ArtifactContent.src` is a `koda-blob://` reference with no
    HTTPS URL anywhere in the DTO.
23. Deleting an artifact persists `artifact.deleted`, and a search for a term only in its text
    returns nothing afterwards (with L25's `search` consumer).
24. When the watcher fails to start with `ENOSPC` (fault injection), the folder is scanned every
    10 min and a file created there is tracked by the next scan.
25. A mirrored `artifact` block from a fake host whose artifact id is a local artifact's id is
    rejected: the local row is unchanged and the mirror detaches; a new id registers an "on host"
    artifact (edge3#5).
26. Device page render: for a `device:` principal, `artifacts.content { purpose: 'viewer' }` of a
    page with `index.html`, `style.css`, `app.js` and `logo.png` returns one document with all
    four inlined and `omitted = []`; a 6 MB video referenced by it is listed in `omitted`; a
    reference to `../secret.txt` is neither inlined nor read; the document starts with L03 §5.10's
    frame bootstrap, and a page that creates an `RTCPeerConnection` finds no constructor.
27. Bridge attachments: an inbound 150 MB file is replaced by a notice and stores nothing; a photo
    is stored on the bound agent and counted in its storage; a voice note with the opt-in off is
    attached as audio with `bridge.voice_not_transcribed` and makes no transcription call; with it
    on, one `transcription` ledger row is charged to the agent and the transcript is delimited as
    untrusted; with the agent-day budget exhausted, no call is made.
28. External-instruction runs (core5#5): a `create_artifact` from an `anyone` agent's
    external-instruction run in conversation C writes under `<outputDir>/external/<C>/` and
    registers an artifact with origin C; an artifact the owner's own run wrote at the top of the
    output folder is not listed or readable from that run.
29. Visibility (§3.1): for a `device:` principal, `blobs.url` and `blobs.read` of a blob whose only
    ref is a tool-result kind (L08) or a message in a conversation the device cannot read return
    `blob.forbidden`; an attachment of a readable conversation is returned. `blobs.reconcile` with a
    ref of a kind that has no resolver in `blob-owners.ts` leaves it in place.
30. `restore` of a deleted artifact onto a path now taken by a different file fails
    `artifact.restore_conflict` and changes neither file; on a headless Core a deleted 60 MB
    artifact (no version blob) is restored from `trash/artifacts/<art_id>/`.
31. Open (§5.10, bridge spy): Open on a `.js` and on a `.py` artifact calls `os.showItemInFolder`
    and never `os.openPath`; on a `.txt` file starting with `#!/bin/sh` it reveals; on a `.pdf` it
    calls `os.openPath`; on a `page` it shows the link confirmation first. After the agent's output
    folder changes, Open on an artifact in the former folder still works.
32. Version rate (§5.7): 600 external rewrites of a 1 MB tracked file in 10 minutes (fake clock)
    leave at most 11 versions and at most 20 version blobs on disk, with no blob kept for the 24 h
    grace after its version was pruned; `create_artifact` called twice within 60 s makes two
    versions. With the agent at `full`, a changed file gets a version row with `blob_id` NULL.
33. Reattach (§5.6 step 3): a tracked file deleted outside Koda and, 10 min later, a new unrelated
    file at another path that receives the same `file_key` (fault injection) creates a new
    artifact; the `missing` row keeps its id, versions and origin.
34. CLI taint mark (§5.6): a tainted fake-CLI run writes `notes.md` (no Koda file tool); the scan
    after the run registers it with the run's `run_id` and L09's `Taint.fileMark` for its realpath
    and sha256 is true; an untainted run's file gets no mark.
35. Page snapshot (§5.9): for a page at the top of the output folder, the frame serves a sibling
    `style.css` and refuses `external/<cnv>/x.txt` and a hidden `.env`; on a device the inliner
    omits them too. A file the owner copies into `external/<C>/` has no origin.
36. Transcript boundary (§5.4): for a session on a local model without audio input, with only a
    cloud transcription model connected and not chosen in Settings, an audio attachment reaches the
    model as the placeholder and no transcription call is made; after the user clicks the chip's
    "Transcribe with {provider}", the `transcript` derivative is sent; with a transcription model on
    the session's own connection, it is sent without the click.
37. File of a block (§2): the bytes that `render_block` stored for a file are read back as they were
    after the file changed on disk. A fork and an export carry them, they go with the last message
    that names them, no event or log holds them, and the block of a host brings them when a person
    opens it.
38. Files of a conversation (§3.3): `artifacts.ofConversation` lists what the runs of the conversation
    made or changed, newest first; a file that two conversations wrote is in both, what a worker made
    is in the conversation that asked for it, and a conversation that made nothing lists nothing.

## 11. Open contract additions

Everything below is in the code since the freeze of M11 (checked name by name on 31 December 2026). The
list stays as the record of where each part came from. What could not be verified against a vendor or a
real machine is in `docs/testing/verify-log.md`. A new request goes here until its owner has taken it.

Satisfied and removed: L24b (prompt blobs and the last payload blob in the install, L24b §5.33.4),
L02 (`trash/artifacts/<art_id>/` with 30-day retention and wipe, L02 §5.1, §5.7; §5.10 here).

Round 6 requests answered by their owners: L30 §5.13 reads the device page document of §5.9
(`ArtifactContent` kind `page`); L09 §5.6.4 decides bridge file sends (§5.11).

### Contracts (coordinator, at the owning milestone)

- Views (R18): `VoiceCapabilities.needs?`; `MessageAttachment.url` from `blobs.url`;
  `ArtifactContent` image gains `src`, and kind `page` `{ blobId, omitted }` for devices;
  `Artifact` gains `currentVersion`; derivative kind `page-inline`; message key
  `artifacts.page_files_on_computer`.
- Review 06: message key `artifacts.open_page_outside` ("This page runs outside Koda, with network
  access") and the composer audio warning (§9) in both languages; the error message of
  `artifact.no_version_copy` names the OS trash on the desktop.
