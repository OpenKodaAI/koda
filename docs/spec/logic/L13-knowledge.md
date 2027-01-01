# L13 — Knowledge base

## 1. Purpose and scope

Knowledge is reference material attached to one agent and indexed for retrieval: uploaded files,
web links, local folders, git repositories and connected sources (GitHub, Notion, Confluence). This
document owns: source kinds and the decision per `KnowledgeSourceBrand`, the ingestion pipeline
(everything → Markdown, structure-aware chunking, embeddings in a worker, progress and statuses),
incremental re-index by content hash, the daily sync, the `knowledge_search` tool and optional
auto-injection, citations (`sources` block), limits, cascade delete and taint.

Not covered: embedding spaces, their versioning and the provider-embedding cost guard (L11 §5.9,
shared), integration accounts and OAuth (L16), SSRF-guarded fetching (L03 §5.11), git hardening
(L20), blobs (L14), prompt placement and token accounting (L07), taint consequences (L09), the
remote-host link (L24b).

Screens served: the shared Knowledge block (editor Knowledge section, creation Abilities step),
`ConnectSourceDialog`, the Home panel Files tab, the `sources` chat block, the `knowledge` category
of `ContextUsage`, the storage `knowledge` category.

## 2. Data model

**`knowledge_items`** — what the user added (one row per list entry in the UI)

| Column                            | Type                             | Null | Default    | Notes                                                                                                                             |
| --------------------------------- | -------------------------------- | ---- | ---------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `id`                              | TEXT PK                          | no   |            | `kno_<ulid>`                                                                                                                      |
| `agent_id`                        | TEXT FK→agents ON DELETE CASCADE | no   |            |                                                                                                                                   |
| `kind`                            | TEXT                             | no   |            | `file` \| `link` \| `folder` \| `repo` (view kind)                                                                                |
| `origin`                          | TEXT                             | no   |            | `upload` \| `url` \| `local-folder` \| `git` \| `connector`                                                                       |
| `name`                            | TEXT                             | no   |            | display name, ≤ 200                                                                                                               |
| `location`                        | TEXT                             | no   |            | file: original path or `upload:<name>`; link: URL; folder: absolute path; repo: path or clone URL; connector: the tool's home URL |
| `source_brand`                    | TEXT                             | yes  |            | `KnowledgeSourceBrand` when `origin = 'connector'`                                                                                |
| `source_account_id`               | TEXT                             | yes  |            | `acc_…` (L16)                                                                                                                     |
| `source_selection`                | TEXT JSON                        | yes  |            | picked folders/pages/repos `{ externalId, name }[]`                                                                               |
| `blob_id`                         | TEXT                             | yes  |            | upload: `blb_…`                                                                                                                   |
| `size_bytes`                      | INTEGER                          | yes  |            | raw bytes of everything fetched                                                                                                   |
| `doc_count`                       | INTEGER                          | no   | 0          | documents indexed (= `itemCount` for connectors)                                                                                  |
| `status`                          | TEXT                             | no   | `'queued'` | §4.1                                                                                                                              |
| `stage`                           | TEXT                             | yes  |            | `fetching` \| `converting` \| `chunking` \| `embedding`                                                                           |
| `progress`                        | REAL                             | yes  |            | 0–1                                                                                                                               |
| `error_code`                      | TEXT                             | yes  |            | message key                                                                                                                       |
| `warning_codes`                   | TEXT JSON                        | yes  |            | e.g. `["knowledge.no_text_layer"]`                                                                                                |
| `skipped_count`                   | INTEGER                          | no   | 0          | unsupported or oversized documents skipped                                                                                        |
| `force_taint`                     | INTEGER                          | no   | 0          | "Treat as untrusted" switch (R11): 1 makes snippets of this item taint the run even when its `origin` does not (§7)               |
| `paused_reason`                   | TEXT                             | yes  |            | `confirm` \| `budget` while ingestion waits for the user (§5.2 cost guard)                                                        |
| `read_images`                     | TEXT                             | no   | `'off'`    | `off` \| `local` \| `model`: text recognition for image-only PDF pages and images (§5.2.1)                                        |
| `ocr_model_id`                    | TEXT                             | yes  |            | model profile id when `read_images = 'model'` (L04, a model accepting image input)                                                |
| `transcribe_media`                | INTEGER                          | no   | 0          | 1 = audio and video files are transcribed (§5.2.1)                                                                                |
| `host_copy`                       | INTEGER                          | no   | 0          | 1 = copied to hosts with automations installed that asked for it (§5.10)                                                          |
| `etag` / `last_modified`          | TEXT                             | yes  |            | links                                                                                                                             |
| `sync_cursor`                     | TEXT                             | yes  |            | repo HEAD commit; Google Drive page token; Dropbox folder cursor; Microsoft Graph delta link                                      |
| `last_synced_at` / `next_sync_at` | INTEGER                          | yes  |            |                                                                                                                                   |
| `added_at` / `updated_at`         | INTEGER                          | no   |            |                                                                                                                                   |

Index `(agent_id, added_at)`, `(status, next_sync_at)`.

**`knowledge_docs`** — one row per indexed document (a file has one; a folder, repo or source many):
`id` INTEGER PK, `item_id` FK CASCADE, `external_id` TEXT (relative path, page id or file id),
`title`, `url` NULL, `mime`, `size_bytes`, `mtime` NULL, `content_hash` TEXT (sha256 of raw bytes),
`markdown_hash` TEXT, `status` (`indexed`\|`skipped`\|`failed`), `skip_reason` NULL, `tainted`
INTEGER 0 (1 = the file carries a matching L09 `tainted_files` mark, §5.2 step 5, §7; re-evaluated
at each ingest, sync and freshness check). UNIQUE (`item_id`, `external_id`); index (`item_id`)
where `tainted = 1`.

**`knowledge_chunks`** — `id` INTEGER PK (rowid, used by FTS and vectors), `doc_id` FK CASCADE,
`item_id`, `agent_id`, `ord` INTEGER, `heading_path` TEXT (`H1 › H2 › H3`), `text` TEXT, `tokens`
INTEGER, `chunk_hash` TEXT (sha256 of `heading_path + '\n' + text`). Index (`doc_id`, `ord`),
(`chunk_hash`).

**`knowledge_chunks_fts`** — FTS5 external content over (`heading_path`, `text`), tokenizer
`unicode61 remove_diacritics 2`.

**`vec_chunks_<ems>`** — `vec0` per embedding space (L11 §2), `rowid` = chunk id, partition key
`agent_id`.

**`embedding_cache`** — `space_id`, `text_hash` (SHA-256 over the JSON array of revision,
dimensions, chunk hash, heading path and exact text, R271), `vector` BLOB, `last_used_at`;
PK (`space_id`, `text_hash`). Reused when a chunk with the same hash appears again (re-index,
duplicate agent, same file on two agents). Rows unused for more than 30 days are pruned weekly.
The same transaction checks the full-text indexes of memories and knowledge chunks.
The previous successful completion determines the next due date across restarts
(L11 §6, R522).
On a cache miss, look up an indexed passage with identical hash, heading path and text
in the target space. Reuse its durable vector before estimating or requesting embeddings,
including during incremental sync, duplication and background indexing. A different
space or a missing vector cannot satisfy that lookup (R482).

**Jobs** use L02's `jobs` queue: kinds `knowledge.ingest`, `knowledge.sync`, `knowledge.delete`,
payload `{ itemId, force }` for ingestion and sync, `dedup_key = 'knowledge:<itemId>'`.
Deletion uses `{ itemId, agentId, repo }` and `knowledge.delete:<itemId>` so cleanup can be queued
atomically even while the prior lease is being cancelled. A duplicate schedules `knowledge.vectors`
for each copied index. It measures the newly created agent outside its creation transaction before
reusing cached or indexed vectors. All four kinds use `max_attempts`
5, progress `{ done, total, phase }` mirrored into the item's `stage`/`progress`. Each ingest or
sync job also registers the L22 `sync_jobs` row `knowledge:<itemId>` and updates it on start,
progress, success and failure, emitting `sync_job.changed` (work#42). An upload is not a source that
syncs: its row exists while the file is read, its automatic retries included, and goes when the item
is indexed, failed or paused. "Sync now" does not start an upload again, so the item alone shows a
failure and offers the retry (`knowledge.retry`). At its start the module drops the rows of uploads
that are not being read (R4669).

## 3. Contract

### 3.1 Queries

| Name                     | Input                                        | Output                                                                                                                                                                                                                                                                                               | Principal      | Errors                                                       |
| ------------------------ | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ------------------------------------------------------------ |
| `knowledge.list`         | `{ agentId }`                                | `KnowledgeItem[]` (≤ 200, `addedAt` order)                                                                                                                                                                                                                                                           | remote-allowed | `agent.not_found`                                            |
| `knowledge.get`          | `{ id }`                                     | `KnowledgeItem & { docs: page, warnings, skipped, lastSyncedAt, nextSyncAt, selection?, accountId? }`                                                                                                                                                                                                | remote-allowed | `knowledge.not_found`                                        |
| `knowledge.docs`         | `{ id, cursor?, limit≤200, tainted?: true }` | page of `{ title, externalId, status, skipReason, sizeBytes, tainted, markedPath? }`; `tainted: true` gives only the indexed documents of marked files; `markedPath` is the marked file behind a document, its own or the archive it came out of, and only a caller at this computer gets it (R5598) | remote-allowed | —                                                            |
| `knowledge.sourceBrowse` | `{ brand, accountId, parentId? }`            | `{ entries: { externalId, name, kind: 'folder'\|'page'\|'repo'\|'file'\|'site'\|'drive', itemCount? }[] }`                                                                                                                                                                                           | local-only     | `integrations.not_connected`, `knowledge.source_unavailable` |
| `knowledge.sources`      | `{}`                                         | `{ brand, mode: 'native'\|'mcp'\|'api', connected: boolean, accountIds, needs?: 'connect'\|'api-credential'\|'byo-app'\|'admin-consent' }[]`                                                                                                                                                         | remote-allowed | —                                                            |
| `knowledge.chunk`        | `{ itemId, chunk: number }`                  | `{ title, headingPath, text, url? }` (for citation preview)                                                                                                                                                                                                                                          | remote-allowed | `knowledge.not_found`                                        |

### 3.2 Commands

Initial media options on file uploads follow the same policy as later edits. Omitted
options retain the default of no recognition or transcription. An OCR model change is local-only even if the caller omits `readImages`. The remote branch is
allowed only when it cannot select a provider model, enable transcription or request
an explicit reread. Check availability for readers explicitly requested.
A disconnected, unchanged provider must never prevent turning off another reader.
Validate availability and the selected route again before each paid dispatch.
A paired client can still turn either reader off. It sends the changed
fields alone, without echoing an already authorized paid reader (R546). Selecting a repository
by grant remains local-only even for a device with management permission.

| Name                          | Input                                                                                                                                                                                                                     | Output                                                                   | Principal                                                                                                                           | Errors                                                                                                                                                                                                                  |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `knowledge.addFiles`          | `{ agentId, uploads: UploadRef[], readImages?, ocrModelId?, transcribeMedia? }` (L14)                                                                                                                                     | `{ items: KnowledgeItem[], skipped: { uploadId, code, existingId? }[] }` | `accessFor` allows remote requests except for a model choice or enabled transcription, which require the local desktop (R481, R546) | `knowledge.limit_reached`, `knowledge.unsupported_type`, `knowledge.too_large`, `storage.quota_exceeded`; per file `knowledge.duplicate` (§5.3: listed in `skipped` with `existingId`, the other files are still added) |
| `knowledge.addLink`           | `{ agentId, url }`                                                                                                                                                                                                        | `KnowledgeItem`                                                          | remote-allowed                                                                                                                      | `knowledge.invalid_url`, `knowledge.duplicate`                                                                                                                                                                          |
| `knowledge.addFolder`         | `{ agentId, grant, include?: string[] }`: `grant` is a path grant (L03 §5.8) for the folder the user picked (the Core opens main's folder dialog, `os.pickFolder`, and mints it) or dropped; a plain path is not accepted | `KnowledgeItem`                                                          | local-only                                                                                                                          | `storage.invalid_dir`, `knowledge.too_large`, `path.grant_invalid`                                                                                                                                                      |
| `knowledge.addRepo`           | `{ agentId, source: { grant } \| { url, accountId? }, ref? }` (`grant` as for `addFolder`)                                                                                                                                | `KnowledgeItem`                                                          | `accessFor` (L01 §3.2): local-only for `grant`; remote-with-approval for `url`                                                      | `knowledge.repo_invalid`, `knowledge.repo_scheme` (URL not `https://`), `git.invalid_ref`, `path.grant_invalid`                                                                                                         |
| `knowledge.connect`           | `{ agentId, brand, accountId, selection: { externalId, name }[] }`                                                                                                                                                        | `KnowledgeItem`                                                          | remote-with-approval                                                                                                                | `knowledge.source_unavailable` (params `needs`), `integrations.not_connected`                                                                                                                                           |
| `knowledge.updateSelection`   | `{ id, selection }`                                                                                                                                                                                                       | `KnowledgeItem`                                                          | remote-with-approval                                                                                                                | —                                                                                                                                                                                                                       |
| `knowledge.retry`             | `{ id }`                                                                                                                                                                                                                  | `KnowledgeItem`                                                          | remote-allowed                                                                                                                      | `knowledge.not_failed`                                                                                                                                                                                                  |
| `knowledge.syncNow`           | `{ id }`                                                                                                                                                                                                                  | `KnowledgeItem`                                                          | remote-allowed                                                                                                                      | `knowledge.busy`                                                                                                                                                                                                        |
| `knowledge.remove`            | `{ ids: ID[] }`                                                                                                                                                                                                           | ok                                                                       | remote-allowed                                                                                                                      | —                                                                                                                                                                                                                       |
| `knowledge.setUntrusted`      | `{ id, untrusted: boolean }`                                                                                                                                                                                              | `KnowledgeItem`                                                          | `accessFor` (L01 §3.2): remote-allowed to turn on; local-only to turn off                                                           | `knowledge.not_found`                                                                                                                                                                                                   |
| `knowledge.resume`            | `{ id, confirmEstimate: true, estimateId? }`                                                                                                                                                                              | `KnowledgeItem`                                                          | local-only                                                                                                                          | `knowledge.not_paused`                                                                                                                                                                                                  |
| `knowledge.setMediaReading`   | `{ id, readImages?, ocrModelId?, transcribeMedia?, reread?: true }` (re-ingests the affected documents)                                                                                                                   | `KnowledgeItem`                                                          | `accessFor`: local-only for a model choice, enabled transcription or explicit reread, else remote-allowed                           | `knowledge.ocr_model_invalid`, `voice.unavailable`                                                                                                                                                                      |
| `knowledge.acceptOcrDownload` | `{}`: consent to download the local OCR language data (§5.2.1)                                                                                                                                                            | ok                                                                       | local-only                                                                                                                          | —                                                                                                                                                                                                                       |
| `knowledge.setHostCopy`       | `{ id, enabled }`                                                                                                                                                                                                         | `KnowledgeItem`                                                          | local-only                                                                                                                          | —                                                                                                                                                                                                                       |

The creation form's knowledge (L10 §5.2) calls the same paths inside `agents.create`.

### 3.3 Tool (semantics; schema in L08)

| Tool               | Input                                          | Result                                                                                 | Risk                                                                                |
| ------------------ | ---------------------------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `knowledge_search` | `{ query, limit = 8 (1–20), item_ids?: ID[] }` | `{ snippets: { ref: 'k<n>', item_id, title, location, heading_path, text, score }[] }` | `read`; taints the run only for snippets of tainting items or marked documents (§7) |

Every snippet is wrapped as untrusted content whatever its item (R11). For a run whose instruction
source is `external` (L09 §5.6) the tool and auto-injection follow the agent's opt-in
`external_knowledge` (L10 §2; off by default, local-only, statement `agents.external_knowledge_risk`
— "People who message this agent from outside Koda can make it quote these documents"): off → not
offered and nothing injected; on → offered and injected as for any run.

**Host runs (R29, R70 4).** On a run executing on a remote-core host, `knowledge_search` and the
run-start auto-injection call back to the desktop through `home.knowledge.search` (L24b §5.19,
inputs `{ rootRunId, runId }`). Auto-injection is that call with `start: true`: the desktop applies
the switch of the agent and the floor of §5.6, and the host waits at most 5 s for it (R5130). While
the Core link is down they search the run's
knowledge copy when it has one (automations installed with `copyKnowledge`, §5.10); otherwise the
tool fails with the retryable `host.home_unreachable` (the model sees it and the run continues) and
auto-injection is skipped for that run.

### 3.4 Streams

None. Progress travels on the change feed: topic `knowledge:<agentId>`, at most one change per item
per 500 ms; `knowledge.list` returns `status`, `progress`.

### 3.5 Domain events

Names follow L18 §2.6 (work#23).

| Event                                                                                                                                      | Persisted     | Payload                       | Consumers                  |
| ------------------------------------------------------------------------------------------------------------------------------------------ | ------------- | ----------------------------- | -------------------------- |
| `knowledge.index_failed` (`code`)                                                                                                          | yes           | `{ itemId, agentId, code }`   | `inbox` (L25)              |
| `knowledge.budget_paused`                                                                                                                  | yes           | `{ itemId, agentId, reason }` | `inbox` (L25 `notice`)     |
| `knowledge.added`, `knowledge.indexed` (`docCount`, `chunkCount`), `knowledge.synced` (`added`, `changed`, `removed`), `knowledge.removed` | no (bus only) | ids, counts                   | change feed, storage (L10) |

Consumed: `embedding.space_building` (L11, bus; backfill), `integration.account_expired` (L16,
persisted; pause sync, §6) and `integration.account_removed` (L16, bus). Agent delete and agent
duplicate reach this module as port calls of L10 §5.4 and §5.3 (`knowledge.copyItems(fromAgent,
toAgent)`), not as events.

The simulator mirrors the visible result of these two operations (R540). A duplicate
owns separate items and chunk identifiers, preserves published documents and starts
with host sharing off. It gets a distinct decision for an interrupted operation.
Each reference to an upload lasts until its owner releases it. This in-memory copy
performs no provider request and records no usage.

## 4. State machines

Register all knowledge job handlers before storage recovers leases (R396). Start
periodic synchronization only on a normal boot. The same owner supplies RPC, prompt
retrieval, agent edits and import. The cache sweeper respects live repository leases.
Use the guarded link client for conditional GETs. Validate every DNS answer before a
repository transfer and pass a single checked address to Git. Without a credential
for the selected account, refuse the transfer before DNS or process creation.

### 4.1 Item status

| From \ Event | job leased                    | stage done | all docs indexed | fatal error / attempts exhausted                             | cost guard or budget (system, §5.2) | `retry` / `resume`  | `syncNow` / daily timer | `remove`   |
| ------------ | ----------------------------- | ---------- | ---------------- | ------------------------------------------------------------ | ----------------------------------- | ------------------- | ----------------------- | ---------- |
| `queued`     | `indexing` (stage `fetching`) |            |                  |                                                              |                                     |                     |                         | `deleting` |
| `indexing`   |                               | next stage | `indexed`        | `failed` (`knowledge.index_failed`)                          | `paused`                            | —                   | — (coalesced)           | `deleting` |
| `indexed`    |                               |            |                  |                                                              |                                     | —                   | `syncing`               | `deleting` |
| `syncing`    |                               | next stage | `indexed`        | `indexed` + warning `knowledge.sync_failed` (old index kept) | `paused` (old index kept)           | —                   | —                       | `deleting` |
| `paused`     |                               |            |                  |                                                              |                                     | `resume` → `queued` | — (stays paused)        | `deleting` |
| `failed`     |                               |            |                  |                                                              |                                     | `retry` → `queued`  | —                       | `deleting` |
| `deleting`   |                               |            |                  |                                                              |                                     |                     |                         | removed    |

View mapping: `queued`, `indexing` → `indexing` with `progress`; `paused` → `indexing` with warning
`knowledge.budget_paused` and a Resume action; `syncing` → `indexed` (the old index serves
queries; a quiet "Syncing" line in the row, UI change); `failed` → `failed`.
Progress = weighted stages: fetching 0–0.20, converting 0.20–0.40, chunking 0.40–0.50, embedding
0.50–1.00, each proportional to documents (or chunks, for embedding) done.

Retries: transient errors (network, 429, 5xx, lock) retry with L02's job backoff, 5 attempts; permanent errors (`knowledge.unsupported_type`, `knowledge.empty`, 401/403/404, size
limits) fail immediately. A link that answers 404 or 410 fails with `knowledge.location_missing`, and
401 or 403 with `knowledge.source_unavailable` (R4421).

## 5. Rules and limits

### 5.1 Sources and connectors

Every source brand of the UI has a path. `mode` says which; `needs` says what the user must still do
(shown on the tile, never a hidden tile):

| Brand                           | Mode     | Mechanism                                                                                                                                                                                                                                                                                                                                      | Account and auth (L16)                                                                                                                                                                                                                                                       |
| ------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `github`, `gitlab`, `bitbucket` | native   | git over HTTPS with the forge account (or a local clone), file tree at a ref (§5.2 `git`)                                                                                                                                                                                                                                                      | the native forge account (L16, L20)                                                                                                                                                                                                                                          |
| `notion`                        | mcp, api | `mcp`: `notion-search` for browsing and `notion-fetch` for each selected page and its children (tool names `m5-verify`, below); `api`: the Notion REST API (`search`, `blocks.children.list`) with the account's API credential, used when the MCP server lacks a fetch tool or the user added the credential (faster, has `last_edited_time`) | the L16 Notion account; API credential optional (L16 §5.13)                                                                                                                                                                                                                  |
| `confluence`                    | mcp, api | `mcp`: `searchConfluence` for CQL search and `getConfluenceContent` for a page (tool names `m5-verify`, below); `api`: Confluence REST `content` with `body.storage` and `lastmodified` CQL, with the API credential                                                                                                                           | the L16 Confluence account; API credential optional                                                                                                                                                                                                                          |
| `google-drive`                  | native   | the `google` Drive read operations of L16 §5.12 (Drive v3): browse with `files.list`; Google Docs exported as HTML, Sheets as CSV, Slides as plain text (`files.export`), other files downloaded (`alt=media`) and converted by §5.2; sync with `changes.list` from the stored page token                                                      | the L16 `google` connector: Koda's client with `drive.file` (files picked with Google's picker) or `drive.readonly` (whole folders), or the user's own Google client (BYO), as L16's Drive row orders                                                                        |
| `dropbox`                       | native   | the `dropbox` read operations of L16 §5.12: `list_folder` (recursive) and `download`; sync with `list_folder/continue` from the stored cursor                                                                                                                                                                                                  | the L16 `dropbox` connector (Koda's public app or BYO)                                                                                                                                                                                                                       |
| `onedrive`, `sharepoint`        | native   | the `microsoft` read operations of L16 §5.12 (Microsoft Graph): `me/drive` and `sites/{id}/drives` to browse, `driveItem/content` to download, `delta` links as the sync cursor; SharePoint pages through `sites/{id}/pages` as HTML                                                                                                           | the L16 `microsoft` connector, auth paths in L16 §5.2's Microsoft row: until Koda's multi-tenant app exists the user's own Entra app registration (`needs: 'byo-app'`); a work tenant may need its administrator's consent, which the guide names (`needs: 'admin-consent'`) |

**Via MCP** sources answer finding 30 this way: the selection is a list of explicit page ids (not a
search), so enumeration is "each picked page plus the descendants the fetch tool returns", capped at
§5.8; there is no change cursor, so the daily sync re-fetches every page and compares
`content_hash`, converting and embedding only changed pages. The tools are called by the Core with
the `system` principal on behalf of the item, read-only (L15 risk class `read`), with the tool names
L16's `m5-verify` record holds. The [Notion guide](https://developers.notion.com/guides/mcp/tools-search)
and [Atlassian tool list](https://support.atlassian.com/atlassian-ai-gateway/docs/supported-tools/)
supply the `m5-verify` names in this table (R573). Validate both tools at
connect and each fresh listing. Authenticated availability remains account-specific.
A server whose tool list lacks them (checked at preview and at
connect) moves the brand to `api` with `needs: 'api-credential'` until the user adds one; a brand
whose L16 entry is gated off shows `needs: 'connect'` with L16's explanation.

`knowledge.sources` returns `mode` (`native` \| `mcp` \| `api`), `needs` and whether an account is
connected; the UI shows every brand and sends a tile with `needs` to the matching L16 flow (connect,
add an API key, set up your own app, ask your administrator) before `ConnectSourceDialog` browses
real entries via `knowledge.sourceBrowse`.

The system reads only the selected account (R1191). Check the delivery gate,
connection, expiry, read policy and applicable OAuth scopes again before
dispatch. Both MCP tools must be enabled, approved and read-only on the same
consented integration server. Call the internal dispatcher with the account
ID and page arguments only. Reject failed calls, unsafe output and invalid
pages before writing the index. A disconnected account cancels work for that
account alone. Bind the complete Notion REST traversal to that account's
lifetime before its first request. Discard a late page even while revocation
is pending (R2193). The Core retains previously published documents.
On restart, a source with a missing owner is detached even if the removal
event was lost. An unchanged Drive selection with its owner still connected
resumes from the saved cursor (R2140).

Use a creation date lower bound for Notion browsing only when the reviewed
search schema exposes that date filter. Never restrict the result to pages
created by the connected user. A warning about ignored filters, truncation
or an unconsumed continuation fails the read with `knowledge.truncated`.
A search result never determines removals.

Notion REST uses the separate credential with verified `read_content`,
the [page-only search filter](https://developers.notion.com/reference/post-search)
and version `2026-12-01`. Page contents come from paginated block children.
Read child pages and nested block lists by ID. Keep the bearer on
`https://api.notion.com` and check credential ownership and scope for each
request. A missing or unverified Confluence site and REST authentication
method leaves its API fallback unavailable. No token is inferred from MCP.

**Native sources** (Google Drive, Dropbox, OneDrive and SharePoint) read through the account's L16
native connector client (L16 §5.12: its host allow-list, Zod parsing of vendor responses, 30 s
timeout and `Retry-After` handling), called by the Core with the `system` principal on behalf of
the item, never through a model. Browsing uses the operations behind the connector's read tools
(search, list folder); sync and ingestion use L16's `knowledgeReads(accountId)` port (L16 §3.5,
§5.12 "Knowledge reads"): `changes(scope, cursor?)` over the change cursor named in the table and
`fetchFile(fileId)`, which stores the bytes (or the Google export) as a blob for §5.2. Exact vendor
operation and field names are fixed by L16's M0 spike per connector (L16 §5.12, `m5-verify`).

Resolve the read method per account (R1190). A tile lists every usable account
and shows the first usable account's method. A missing fetch tool on one
account does not hide a reviewed MCP pair on another. With no usable accounts,
show the outstanding requirement. A truncated replacement of an existing
connector snapshot fails before publication, preserving the last complete index.

A cursor is valid for one account and one selection. A successful complete
read without a cursor reconciles the whole selected set, even if the adapter
also returns an empty list of removals. This applies to the first sync, a new
selection and an account replacement. An incomplete listing cannot establish
that an omitted document disappeared. For a continuation, an explicit list
of removals describes a delta. An empty list preserves unchanged documents
(R548). A failed read leaves the previously published index available.

Connector access is read-only; a knowledge item never writes to the source.

### 5.2 Pipeline

When committing an agent import, run the same address and duplicate checks as for a newly
added link. Apply `force_taint` to both imported links and uploads. Insert items and their
initial jobs in the agent transaction so a failed commit schedules no network fetch (R309).

Apply §5.3 to imported uploads by blob identity, even across different names.
An import has no per-file skip result. Reject a duplicate with `knowledge.duplicate`
and roll back the transaction. Charge the blob once per agent until its last item
is removed. An item pending deletion still owns its bytes but does not block a
replacement upload (R512).

Runs in the **ingest worker** (parsing) and the **embedder worker** (vectors) (L02); the Core thread
only schedules jobs and writes batches. At most 2 items ingest concurrently; embedding batches of
64 chunks.

1. **Fetch.**
   - `upload`: read the blob (L14).
   - `url`: GET through L03 §5.11's guard with its `knowledge-link` consumer row (redirects,
     timeout, body cap and user agent are that row's; values requested in §11), accepting
     `text/html`, `text/*`, `application/pdf` and the document types below only; sends
     `If-None-Match`/`If-Modified-Since` on sync.
   - `local-folder`: walk with realpath checks (no symlink escape, L09 §5.9 denylist), honour
     `.gitignore` and `.kodaignore`, skip hidden dirs, `node_modules`, `.git`; `include` globs
     optional. A sensitive file (L09 §5.2 step 18) is skipped here and in `git`: it would reach
     snippets and embedding calls without a card. A person can add it as a file of its own (R5705).
   - `git`: local path read at `HEAD` of the chosen ref, or a shallow clone
     (`git clone --depth 1 --filter=blob:limit=1m --no-recurse-submodules`) into
     `cache/agents/<agentId>/repos/<kno>` (data dir); sync is `git fetch` then
     `git diff --name-status`. Hardening (work#35): a clone URL must be `https://` (anything else
     fails `knowledge.repo_scheme` at add time); clone and fetch run with `GIT_ALLOW_PROTOCOL=https`;
     submodules are never fetched; every git call on a knowledge repo, local-path repos included,
     uses L20's neutralised configuration for untrusted reads and its `--end-of-options` rule, so a
     ref starting with `-` fails `git.invalid_ref`.
     Validate the unnormalized HTTPS URL and the ref with the repository reader's own rules
     before persisting an item and again before ingest. Never persist embedded credentials or
     query strings in repository locations (R323).
     Repository transfers require an L03-approved public address pinned to the requested HTTPS
     host and port. Refuse redirects, URL userinfo, query strings, transport overrides and missing
     pins. Restrict the authority to an IP literal or DNS labels and a nonzero port so the
     name cannot supply wildcard or option syntax to the resolver. A private source needs the
     selected `acc` ID's own short-lived credential helper. Without
     that grant the sync fails with `integrations.account_expired`. The reader has no access to the
     token. Require the exact HTTPS authority and repository path for
     each helper request. Share L20's credential channel and frame
     validation. Require the current GitHub or GitLab read policy before
     and after credential lookup (R1192, R2365, ADR 0095). If system netcat is missing on
     Linux, use the sandbox prerequisite `/usr/bin/socat` for the same private
     Unix socket. Neither relay is resolved from the repository or PATH
     (R2212). A GitHub or GitLab selection
     contains repository URLs at HEAD, ingested through the same protected Git
     reader as a private URL. A multi-repository selection uses a full scan
     and repository-qualified document IDs. Never resync a detached private repo as public.
     Git uses a private home and the restricted environment of L03 §5.5.
     Read committed regular blobs in Git tree order, skipping symlinks, gitlinks, denied paths,
     filtered blobs and files over 1,000,000 bytes. Verify each binary frame against its object
     ID. Apply the 5,000-file limit to the entire selected revision, including during incremental
     sync. A file that crosses this boundary enters or leaves the indexed set even if its contents
     did not change. Return an explicit removal list for a delta, including an empty list for an
     unchanged selection. Reconcile a full snapshot when the prior revision is unavailable.
     Batch size queries over at most 5,001 candidates or 512 KiB of path records, whichever
     comes first. Batch reads over at most 5,000 files and 8 MB of content. Verify the
     returned object ID, length and content hash for each distinct object in a batch. Within
     a batch, request a shared object only once. Keep the selection limits and byte budgets
     per path, retain tree order and give each path independent bytes. Recheck the object in
     each new batch or revision (R552).
     Pass `-c core.longpaths=true` on each private Git invocation. A SHA-256 pack and
     its index can exceed 260 characters in a temporary cache on Windows. Do not update
     any persistent configuration to access them. Start commands in the private staging
     directory. Pass its constant repository child as a relative Git directory so that pack
     and index paths remain short even during Git initialization (R356).
     For local repositories, resolve files or packed references inside the grant. Recheck each
     path component before reading and the file identity before and after copying. Use only loose
     objects and pack data with their indexes. Reject external Git directories, hardlinked source
     files and substituted metadata paths. Ignore hooks, includes, alternate object stores, filters
     and uncommitted content (ADR 0035).
     For remote sync, check the effective URL with transports disabled before each transfer.
     A fresh private bare directory receives the shallow clone or fetch. For a non-default initial
     ref, fetch that exact ref after cloning. Clear generated promisor configuration before
     inspecting the tree. Reuse cached objects only for offline comparison and publish the new
     shallow snapshot after the consumer finishes. Cancelling or abandoning iteration releases the
     staging space and leaves the previously published cache intact.
     Observe L20 §5.1's process limits of 15 seconds for a diff, 120 seconds for a fetch and
     30 minutes for a clone. Limit stdout to 32 MiB per process. If a listing reaches that limit,
     use only complete tree records and report truncation. An oversized diff falls back to the
     current bounded selection with the same warning and no partial deletion list.
   - `connector` (via MCP): call the fetch tool for each picked page and each descendant it
     reports; Notion returns Markdown, Confluence returns storage-format HTML (converted below).
     Tool calls are rate-limited to 3 per second per account.
2. **Convert to Markdown.**

   | Input                                | Converter                                                                                   | Notes                                                                                                                                                                                             |
   | ------------------------------------ | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | PDF                                  | `unpdf` text per page                                                                       | pages without a text layer go to §5.2.1 when `read_images` is on, else add `knowledge.no_text_layer`; a PDF with no text and reading off fails `knowledge.empty` with the hint to turn reading on |
   | DOCX                                 | `mammoth` → HTML → `turndown`                                                               |                                                                                                                                                                                                   |
   | PPTX, XLSX, ODT, ODP, ODS            | `officeparser`                                                                              | sheets as Markdown tables, ≤ 2 000 rows per sheet                                                                                                                                                 |
   | HTML, links                          | `defuddle` (with `linkedom`) → `turndown`                                                   | main content only; title from the page                                                                                                                                                            |
   | Markdown, text                       | as is                                                                                       |                                                                                                                                                                                                   |
   | Code (by extension, L14 §5.8 list)   | fenced block with language                                                                  |                                                                                                                                                                                                   |
   | CSV/TSV                              | Markdown table, ≤ 2 000 rows                                                                |                                                                                                                                                                                                   |
   | JSON, YAML, TOML, XML                | fenced block                                                                                | ≤ 1 MB                                                                                                                                                                                            |
   | Images (PNG, JPEG, WebP, TIFF, HEIC) | §5.2.1 text recognition                                                                     | when `read_images` is off: skipped, and a single upload is refused with `knowledge.needs_reading` (params `kind: 'image'`), whose message offers turning reading on                               |
   | Audio and video                      | §5.2.1 transcription                                                                        | when `transcribe_media` is off: skipped, single upload refused with `knowledge.needs_reading` (`kind: 'media'`)                                                                                   |
   | Archives (zip, tar)                  | expanded in the ingest worker under L10 §5.9's import limits, then each entry by this table | nested archives one level deep                                                                                                                                                                    |
   | Other binaries                       | skipped                                                                                     | single upload refused with `knowledge.unsupported_type`                                                                                                                                           |

   MIME comes from content sniffing (L14 §5.2), never from the extension alone.

3. **Chunk** (structure-aware): split the Markdown by headings, then paragraphs, then sentences,
   never inside a fenced code block or table row; target 600 tokens, min 400, max 800; overlap 12 %
   (about 70 tokens) taken from the previous chunk's tail; each chunk carries its heading path.
   Tokens are counted with L07's estimator. Code files split at top-level blank-line boundaries up to
   800 tokens.
4. **Embed** each chunk text prefixed with its heading path (document prefix per model, e.g.
   `passage: ` for e5) in the active space; look up `embedding_cache` first.
5. **Write** in transactions of 3 ms, in steps of at most 32 chunks (R5499): chunks, FTS rows, vectors, doc row, item counters;
   then update storage counters (L10 §5.7) after L02's `storage.assertQuota(agentId, bytes)`.
   **File-taint mark** (work5#3). For every document read from this computer's disk (`local-folder`,
   a local-path `git` repo, an upload whose original path is known), the doc row's `tainted` is
   set from L09's `tainted_files` (L09 §5.15 effect 5, read through L09's port `Taint.fileMark`, L09
   §3.2): 1 when a mark exists for its realpath and
   its sha256 equals the bytes indexed, else 0. The value is re-evaluated at every ingest, re-index,
   daily sync and freshness check (§5.3, §5.4), also for a document whose content is unchanged, so
   a mark added after indexing is picked up and a mark the user cleared
   (`guardrails.clearFileTaint`) or that L09 removed stops counting at the next pass; `syncNow`
   runs one at once. Marks cover files written by a tainted run through Koda's file tools, through
   a mediated CLI write or edit call, and files L14's CLI-runtime scan attributes to the run (L09
   §5.15 effect 5, L14 §5.6), so a file an agent CLI wrote after reading untrusted content taints
   here as one written by the native runtime does.

#### 5.2.1 Reading images and media (opt-in per item)

OCR has its own consent and revision-specific cache. Only verified English and Portuguese
language data are passed to the offline runtime. Neither download grants permission for
the other (R271).

- **Images and image-only PDF pages**, with `read_images`:
  - `local` (ADR 0005): the ingest worker decodes the image or renders the page (150 dpi, EXIF
    stripped) and hands the bitmap to a Tesseract build compiled to WebAssembly running in the
    embedder worker, with the English and Portuguese language data downloaded on demand after one
    consent exactly like the embedding model (pinned host, revision and sha256 in the app's model
    manifest, checked before use; `knowledge.acceptOcrDownload`). Free, offline, 60 s per page
    timeout. Until consent the item shows "Download text recognition" with the download size read
    from the manifest. The shared Settings control shows the pinned host and exact manifest
    byte count before confirmation. Cancelling the request starts no transfer. A changed size
    or a failed integrity check requires fresh confirmation. Show byte progress and offline
    readiness separately for OCR and local search (R486). Size and speed budgets are measured
    at M4 (ADR 0005).
  - `model`: the page image (rendered at 150 dpi, EXIF stripped, L14 §7) is sent to
    `ocr_model_id`, a connected model that accepts image input, with the instruction "transcribe the
    text as Markdown". The §5.2 cost guard applies (estimate from the page count and L04's price,
    confirm above 200 pages, budget check per batch); calls go to the ledger with
    `purpose = 'ocr'`. The model's output is untrusted text like any page.
  - Recognised text is marked in the chunk's heading path (`… › page 4 (recognised)`) so citations
    show it came from recognition.
- **Audio and video**, with `transcribe_media`: the audio track (video demuxed in the worker) is
  transcribed through L14's transcription path (`voice.capabilities.dictation` must be true; L14
  §5.5), in 10-minute segments, ≤ 4 h per file; each segment is a section with its time range as the
  heading. Cost guard and ledger `purpose = 'transcription'` as above.
  A dedicated worker reads bytes in memory. Repackage only the first usable audio track,
  preserving its encoding. Segment at packet boundaries, start each clip at timestamp zero
  and send its actual audio MIME type. Check the four-hour limit before any paid operation.
  Do not copy pictures, source metadata, subtitles or video. The original time range stays
  local for attribution (R300).

**Cost guard on provider spaces (work#34).** When the active space is a provider space (L11 §5.9),
before embedding an item the job counts each distinct uncached passage, including the model's
document prefix, heading path, newline and body. Apply the same token estimator to the full
string in quotes, batch admission and dispatch. The stored chunk count is for the body alone.
Yield and check cancellation between batches of 64 while counting new passages.
Obtain cost from L04's price rule. Recheck the workspace budget immediately before dispatch.
If the balance changed, pause with the unsubmitted remainder and retain the completed batches.
A kill, route failure or provider error remains separate (R534). Above 1 000 000 tokens the item
goes `paused` (reason `confirm`) and `knowledge.budget_paused` raises an inbox notice with the
estimate. A quoted operation can also include `purpose` (OCR, transcription or embedding),
`modelId` and `estimateId` (64 lowercase hexadecimal characters). When known, the quote
reports `pages` for OCR (one page for a standalone image) or `durationMs` for transcription.
These are optional nonnegative integers, independent of the embedding token count (R491).
For document confirmation the count is all pages that require paid recognition.
For a budget stop report just the next unapproved unit (one image or page, or the
duration of the actual segment). Persist known quantities in the offer so a restart
shows the same units. Interrupted requests with unknown delivery must not invent
a remaining amount or cost (R511).
The client echoes the estimate identifier in `knowledge.resume` with `confirmEstimate: true` to approve the displayed work.
Every pause receives a fresh identifier, even for another budget hold, identical work or
an uncertain delivery (R531). Store it separately from the private work fingerprint.
Keep the identifier across restarts. Issue a local one at boot for a legacy or detached
pause without one. A stale or omitted identifier returns `knowledge.not_paused`.
Consume the matching identifier in the same transaction as the new job. Replaying an
acknowledged command can return its prior receipt without accepting any later decision.
After refusal, refresh the request and wait for another decision. Show the operation and
model with the applicable units (pages, seconds or tokens) when known. Mark unknown cost
explicitly and never round a positive estimate to a free operation. Each estimate identifier
starts a fresh confirmation, even when it arrives during acknowledgement of a prior stage.
A budget retry or an interrupted-delivery decision grants no subsequent estimate (R488). Each embedding batch on a
provider space first checks the workspace-month budget (L09 §5.13); a batch that would exceed it
pauses the item with reason `budget`. Local spaces cost nothing and skip both checks. Embedding
calls are recorded with `purpose = 'embedding'` (L21).

Only the pending quote for this item can be accepted. Match the operation, source bytes,
model and estimate again before proceeding. For embeddings include the active space revision
and ordered pending passage keys. Retain exact approvals across pauses of this ingest,
including other scans and the approved remainder after committed batches. A legacy pause
without a quote triggers reevaluation. Ignore legacy job confirmation flags (R478).

### 5.3 Incremental re-index

Store the job's `force` value with its item in `kernel_meta` until the ingest or sync
ends (R532). Resuming a pause keeps that value across restarts and confirmation
stages. An incremental sync skips unchanged files even after an embedding decision.
When reading options change, force conversion of the affected documents only (R546).
An image-mode or model change affects images and PDF pages. A transcription change
affects audio and video. Compare effective options after merging the patch. An
equivalent update leaves jobs, pause identities and previous results untouched.
An explicit local `reread: true` requests a full pass even if nothing changed.
Record a single-reader scope with the job and paused mode. A change to both readers
can revisit both media types. Reuse unchanged published content for all other types.
Keep anti-replay checks for interrupted media and ordinary budget decisions.
For older
pauses recover the mode from the latest retained job for this item since the last
published index. If that evidence has expired, resume incrementally. The owner can
select the local reread action to request a complete pass.

- Item level: an upload whose blob hash equals an existing item's on the same agent returns
  `knowledge.duplicate`.
- Doc level: on sync, a doc whose `content_hash` is unchanged is skipped (no convert, no embed);
  only its `tainted` value is re-evaluated (§5.2 step 5).
  Folders compare `size + mtime` first and hash only on change; repos use `git diff`; MCP sources
  re-fetch and compare `content_hash`; links use ETag/Last-Modified, then the hash.
- Chunk level: for a changed doc, new chunks whose `chunk_hash` matches an old chunk keep its row
  and vector; only new hashes are embedded; vanished chunks are deleted.
- Duplicating an agent (L10 §5.3) copies items and chunk rows and takes vectors from
  `embedding_cache`, so no embedding call is made. For a paused copy, allow exact
  matches in the active space from either the cache or an existing published vector.
  Keep misses out of background indexing while paused. Skip unpublished documents and
  items being deleted. Account for each vector under the new owner (R541).

#### 5.3.1 Publishing a replacement (R276)

**Context.** The previous index stays searchable during a sync. A worker can stop after writing
one batch, and paid OCR or transcription can pause before the next page or segment.
Pass the exact authorised model id through each segment. A change to the voice route while the
worker is decoding must stop that request before audio leaves the Core. An unknown time or
page price stays null. A per-image fee can estimate the image component of a scan.

**Decision.** Stage new chunks in groups of at most 500 under hidden documents with status
`skipped` and a reserved `staging` skip reason for new documents or a U+0001 external ID prefix for replacements. Exclude them from document pages, retrieval
and host snapshots. Publish all document identities and reuse unchanged chunk IDs in one
transaction, then reclaim displaced rows in bounded batches. Reclaim abandoned staging on retry.
Cache redacted paid media results in `kernel_meta` under `knowledge-media:<itemId>:` plus a digest
of purpose, model, input bytes and page or segment position. Clear checkpoints on success or
removal. The provider adapter owns authorization, budget rechecks and ledger entries.

**Consequences and alternatives.** Staging can temporarily consume extra quota. In-place deletion
before conversion would instead lose a usable index on failure. Holding a writer transaction
through provider calls would block unrelated commands. A failed source scan keeps the old index,
while a completed scan reporting no remaining files retires them.

#### 5.3.2 Interrupted paid media (R439, ADR 0043)

Before requesting a page or audio segment, check consent, availability, policy and budget.
After admission, save its digest under `knowledge-media:<itemId>:pending`. Save no source
bytes or credentials there. Atomically replace the marker with the redacted result. A
definite failure before sending or an explicit provider rejection clears the marker and
follows normal retry rules. The provider owns the ledger, including unknown usage on lost
responses (L04 §5.10 and L21 §5.8).

On a lost response, failed checkpoint write or reboot with a pending marker, pause the item
for confirmation with unknown cost and `agents.indexing.mediaInterrupted`. Warn the owner
that another attempt can incur another charge. In the source details dialog, show an explicit
retry action alongside this warning. Disable it during submission and acknowledgement. Keep
the token and cost estimate action for ordinary admission pauses.
A queued job, a change of reading settings
or a prior approval cannot clear the marker. A fresh local `knowledge.resume` consumes it
and queues the retry in the same transaction. Each new attempt checks policy and budget
again. Prompts for a large scan or embedding estimate remain separate. Completed parts are
reused only when their full checkpoint identity matches. Removing the item clears both the
pending marker and the completed parts.

During agent duplication, copy successful redacted parts of an unfinished first ingest
or refresh under the new item id. If a previous index exists, keep it searchable during
the interruption. Give the copy its own pending marker, original sync mode and local
retry decision. Keep unresolved media blocked until that decision is accepted. Do not
transfer a quote or approval from the source. Successful recovery schedules the copy's
next sync under §5.4 and leaves the original pause intact (R479, R533).

At boot after queue recovery, check busy items for a live ingest or sync job. If none
exists, fail an initial ingest for manual retry. A sync keeps its previous index with
a sync failure warning and normal next due time. Unresolved media takes precedence
over either outcome, including on the last lease (R480).

### 5.4 Daily sync

`link`, `folder`, `repo` and `connector` items sync once per 24 h: `next_sync_at = last_synced_at +
24 h + jitter(0–60 min)`. When the app was not running, due items sync after boot, at most 4 at a
time, starting 2 minutes after boot. Uploads never sync. Folders also get a stat-only freshness
check when a run of the agent starts and the last check is older than 1 h, which also re-evaluates
each document's `tainted` value (§5.2 step 5). `syncNow` runs at once.
Sync activity feeds `StatusSnapshot.sync` (L22).

### 5.5 Retrieval

`knowledge_search` and auto-injection use the same hybrid query as memory (L11 §5.6: query-term
filtering, cosine floor, RRF with k = 60) over the agent's chunks in partition `agent_id`, top
`limit`, at most 2 chunks per document, adjacent chunks of the same document merged. Text-only mode when no
space is active. Each result gets a run-local `ref` (`k1`, `k2`, …) stable within the run.

After restoring a backup and reopening the profile, a search without an item filter
must still exclude other agents’ chunks, including when sqlite-vec is unavailable.
Reopening an indexed scan must preserve its chunks without repeating OCR. When
a foreign restore resets provider credentials, keep retrieval text-only if no local model is
available. Reconnecting and selecting a provider model authorizes a new backfill
under the usual L11 confirmation rules (R497).

If no indexed chunk is eligible for this agent and item selection, return an empty result
before submitting query text for embedding or launching the ranking worker (R445).

For a search without an item filter, take the nearest 50 vectors in the agent partition
and include any ties at the cutoff. Check each candidate against the current item owner,
item status and document status. If fewer than 50 eligible rows survive before the cosine
floor, repeat the exact search over eligible rows. An explicit item selection always uses
the eligible set first (R399).

New knowledge tables allocate blocks of 192 vectors. Each block holds 288 KiB of E5
float32 data. Existing tables and memory tables keep their original block size. To make
ties independent of block boundaries, the worker requests two pages of 50 hits plus a sentinel.
It orders hits by distance, then by most recent update and highest sequence number.
If the 50th distance also reaches the sentinel, one exact cosine query sorts the eligible
set with the same criteria. This covers even ties beyond the extension's KNN limit.
Only the top 50 enter rank fusion. The worker returns scores and IDs (R415).

### 5.6 Auto-injection

When `agents.knowledge_auto_inject = 1` (default) and the agent has at least one `indexed` item, at
the start of each run the triggering message (≤ 512 tokens) is used as the query; results that
pass L11 §5.6's admission rule (both lists, or vector-only above the higher floor; work#31) up to
L07's budget (6 chunks, 4 000 tokens, L07 §5.8) are placed in the turn context (section 13, L07,
frozen at the run's first model call, core#29), each wrapped as untrusted content with its `ref`,
title and heading path. The agent is told it may cite `[k1]`. Injection is skipped when the run is
a routine whose instruction has no text query, and for external-instruction runs (L09 §5.6) unless
the agent's `external_knowledge` is on (L10 §2, §3.3 here), in which case they get injection and
`knowledge_search` as any run does (work4#17).

### 5.7 Citations

At the end of a run, the Core appends one `sources` block to the final assistant message listing the
distinct knowledge documents whose chunks entered the run's context (injection or search), ordered
by best rank, at most 8. Each entry: `title`, `url` (link URL, connector web URL, or
`koda://knowledge/<kno>?doc=<docId>&chunk=<chunkId>` for files, folders and repos, which the renderer opens in the
knowledge preview or reveals the file). The preview reads the exact `knowledge.chunk` identifier
within its item. Older document-only links cannot identify a particular chunk (R405). Other fields include `site` (host or brand name), `brand`, and `ref`. If the
model's text contains `[kN]` markers, only cited refs are listed. The block is a record of what was
consulted, not a claim about correctness. The writer filters against all closed text blocks of
that assistant message and appends the result in the same transaction as completion. Cancelled and
failed messages do not receive a new sources block. Run-local references expire after commit (R403).

### 5.8 Limits

| Limit                        | Value                                     |
| ---------------------------- | ----------------------------------------- |
| Items per agent              | 200                                       |
| Uploaded file                | 100 MB                                    |
| Link body                    | 10 MB                                     |
| Folder                       | 5 000 files, 2 GB, files > 20 MB skipped  |
| Repo                         | 5 000 indexed files, files > 1 MB skipped |
| Connector selection          | 2 000 documents per item                  |
| Chunks per agent / workspace | 100 000 / 500 000                         |
| `knowledge_search` calls     | 20 per run                                |
| Auto-injected context        | 6 chunks, 4 000 tokens (L07)              |

Limits hit during ingestion stop the item at the limit with warning `knowledge.truncated` (indexed
docs stay usable). Ingestion also stops with `storage.quota_exceeded` when the agent's storage is
`full` (L10 §5.7).

A Git sync reserves both agent and workspace capacity for its private staging directory. It
checks disk state before creating the stage, reserves object copies before writing and measures
transfer growth during and after Git, including when the server ignores the blob filter. On
exhaustion, stop the process group and discard the stage. Git can briefly create a symlink
to probe the filesystem or unlink a file during sampling. Count the entry itself without
following links. After Git exits, validate the stage again and reject any remaining link
before reading, publishing or deleting it (R430). Keep the item cache and stage out of
eviction while a reader holds them. Publish only after a complete read, charge the difference in
cache bytes and release temporary reservations on every exit. Removing an active item cache
returns `knowledge.busy`. Validate the owner IDs, canonical directories and file identities before
deletion, refusing symlinks and substituted roots. A queued deletion can outlive its agent.
Once the cache files are removed, an absent agent needs no further storage debit.

### 5.9 Remove and cascade

`knowledge.remove` sets `deleting`, cancels the item's job, then deletes chunks, FTS rows, vectors
and docs in batches of 500, releases the `knowledge_item` blob ref (L14 §2), deletes a repo clone, and
emits `knowledge.removed`. Agent delete removes all items the same way. Past `sources` blocks keep
their entries; opening one of a removed item shows "removed".

### 5.10 Knowledge on hosts (R62, R70 4)

Host runs search through home services while linked (§3.3). For automations installed on a host
(L18 §5.13.2) the user may copy knowledge so their runs can search while this computer is off:

- `automations.installOnHost { copyKnowledge: true }` copies every item of the agent whose
  `host_copy = 1` (set per item; the install dialog lists items with size and lets the user tick
  them). Copied: the passages of the item's published documents, never the source files, vectors or
  credentials, so the host searches the text only (R5129). When the words of its runs come from
  outside, nothing is copied unless the agent has `external_knowledge`.
- The passages of an item are one file. It travels with the automation's install (L24b §5.33.4),
  again when a document of the item was published anew, and at once while linked. An item with more
  than 64 MiB of passages makes the install fail with `host.bundle_too_large`.
- The host builds the index for a run when that run first needs it, and drops it with the run.
- Removing the item, turning `host_copy` off, or uninstalling the automation deletes it on the host
  at the next link; the dialog states that the host may hold it until then and that the host's
  user can read it.
- Taint is unchanged: snippets from a copy taint exactly as their item and document would (§7);
  the doc `tainted` value travels with the copy and is refreshed with it.

## 6. Failure and recovery

| Failure                                              | Behaviour                                                                                                                                                                                                                          | User sees                                             |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Network error / 429 / 5xx                            | retry with backoff (§4.1)                                                                                                                                                                                                          | progress pauses; after 5 attempts `failed` with Retry |
| 401/403 on a connector or private repo               | item `failed` `integrations.account_expired`; sync paused for that account                                                                                                                                                         | row failed; inbox item to reconnect (L16)             |
| Converter throws or times out (60 s per doc)         | doc `failed`; item continues                                                                                                                                                                                                       | item indexed with warning "N files skipped"           |
| Embedding fails                                      | chunks saved without vectors; re-embed queue retries; FTS still serves                                                                                                                                                             | item `indexed`                                        |
| Crash mid-ingest                                     | jobs `leased` at boot return to `queued` until attempts run out (L02, R480); job resumes; written batches are kept and deduped by hash                                                                                             | progress continues                                    |
| Ingest worker killed mid-item                        | the attempt fails and is retried with L02's backoff; written batches are deduped by hash                                                                                                                                           | progress pauses, then continues                       |
| Host link down during a host run (R29)               | the knowledge copy is searched if the run has one; otherwise `knowledge_search` fails `host.home_unreachable` (retryable) and auto-injection is skipped                                                                            | the tool error in the run's work block                |
| OCR or transcription fails for a page or file        | that document `failed` with the reason; the item continues                                                                                                                                                                         | "N files skipped" with the reason                     |
| Microsoft tenant refuses consent                     | `knowledge.source_unavailable` with `needs: 'admin-consent'`                                                                                                                                                                       | tile explains what to ask the administrator           |
| Provider embedding over threshold or budget          | item `paused`; old index (on sync) keeps serving                                                                                                                                                                                   | row "Paused" with the estimate and Resume; inbox item |
| Folder moved or deleted                              | sync fails `knowledge.location_missing`; old index kept                                                                                                                                                                            | row failed with Retry                                 |
| Account removed (`integration.account_removed`, L16) | items of that account keep their index and stay searchable, stop syncing (`next_sync_at` null, no job), and report `needs: 'connect'`; connecting an account of the same brand and picking the item's selection again resumes sync | row "Connect an account to keep this in sync"         |
| Embedding space rebuild                              | backfill re-embeds all chunks (L11 §5.9)                                                                                                                                                                                           | items stay `indexed`                                  |

## 7. Security

- **Taint (R11, work#15):** all knowledge content is untrusted data and every chunk is delimited
  and labelled as such in the prompt (L07). Whether a chunk entering the context (search or
  injection) taints the run depends on its item:

  | Item `origin`                                                                                    | Taints (source `knowledge`, L09)   | Reason                                                                                                                                                                          |
  | ------------------------------------------------------------------------------------------------ | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `url`                                                                                            | yes                                | third-party page                                                                                                                                                                |
  | `git` (cloned or local-path repo)                                                                | yes                                | a repository carries other people's text even when it sits on disk                                                                                                              |
  | `connector`                                                                                      | yes                                | content from a connected service                                                                                                                                                |
  | `upload`, `local-folder`                                                                         | no, unless `force_taint = 1`       | the user vouched for it when adding it; tainting on every hit would make each agent ask for every sensitive action and train blind approval                                     |
  | any item created by an agent import (L10 §5.9: a folder, a zip or `fromArchive`)                 | yes: `force_taint = 1` at creation | the package is untrusted input and the user did not add its files from their own disk; turning the switch off (local-only) is the user's vouching                               |
  | any item: chunks of a document with `tainted = 1` (a matching `tainted_files` mark, §5.2 step 5) | yes, as with `force_taint`         | Koda itself recorded the file as written by a tainted run; the user's vouching for the folder does not cover text a run planted there after reading untrusted content (work5#3) |

  R11 stands: the mark is Koda's own record, not a change of the default. The item row shows
  "Contains files written after untrusted content" (key `knowledge.contains_tainted_files`, with
  the count) and links each file to `guardrails.clearFileTaint` (L09), the existing way to clear a
  mark; the screen then asks for `knowledge.syncNow`, which indexes it as untainted.

  A non-tainting chunk still sets L09's "exposed" flag on the run, so memory, skill and
  instruction writes after it ask (L11 §5.2, L12 §5.5), while sensitive tool classes do not.
  The "Treat as untrusted" switch is on the item row; turning it off is local-only.

- **SSRF:** links and redirects go through the L03 fetcher (private ranges, localhost and
  link-local addresses refused unless the user added a host exception).
- **Local files:** folder and repo paths arrive only as path grants of a folder the user picked or
  dropped (L03 §5.8, §3.2), so a compromised renderer cannot name one; they are realpath-checked against L09 §5.9's path denylist
  (the data dir, `~/.ssh`, credential stores, CLI configs) at add time and at every sync; symlinks that leave the
  root are skipped.
- **Connectors** call only read tools (MCP), native connector read operations (L16 §5.12) or read
  git operations; tokens stay in the vault (L03/L16) and never reach the ingest or embedder workers. MCP tool output is untrusted like any page.
- **Parsing hostile files:** parsers and image decoding run in the ingest worker with a 60 s timeout
  and a 1 GB heap cap per worker; a crash kills only the worker, which restarts. Text recognition
  receives only decoded bitmaps in a separate instance of the embedder worker, with its 60 s
  per page timeout (ADR 0005, ADR 0033). A timeout discards that channel alone. The local worker
  yields between slices of a 64-passage request to run pending interactive queries first.
- Remote principals cannot add local folders or local repos (`local-only`), and cannot clear the
  "Treat as untrusted" switch.
- **Repositories (work#35):** clone URLs are `https://` only, `GIT_ALLOW_PROTOCOL=https`, no
  submodules, L20's neutralised git configuration for every call (local-path repos included), so a
  repository's `.git/config` cannot make Koda run a program.
- **Paid embeddings:** large provider-space ingestion needs confirmation and respects the
  workspace-month budget (§5.2).

## 8. Performance

Stage at most 32 new text chunks in one step. A transaction takes steps for 3 ms of the clock and
then other work has its turn (R5499). Yield after a full batch and
at least every 16 documents, including documents without text. Keep only the initial
vector reuse candidates in this step. The background queue still checks every missing
vector. These are scheduling limits, with no change to the document limit, 64-passage
model batches, 500-row cleanup limit or atomic publication. In the accounted PDF
measurement, report insertion and commit time separately (R494).

Measure the offline OCR worker on the same generated 150 dpi bilingual page with the
pinned English and Portuguese data. Include interactive requests and batches of 64 texts
in both the baseline and the concurrent OCR trial. See the
[measurement protocol](../../testing/verify-log.md#local-inference).

| Operation                                 | Budget                                         | Technique                                        |
| ----------------------------------------- | ---------------------------------------------- | ------------------------------------------------ |
| Ingest 100-page PDF                       | ≤ 30 s with the local model on a 4-core laptop | worker parse, 64-chunk embedding batches         |
| `knowledge_search`                        | ≤ 60 ms p95 at 100 000 chunks per agent        | worker read connection; FTS + partitioned `vec0` |
| Core thread stall from ingestion          | ≤ 8 ms per write transaction                   | slices of 3 ms, yield between two (R5499)        |
| Re-sync of an unchanged 5 000-file folder | ≤ 3 s                                          | stat-only comparison                             |

Run `KODA_KNOWLEDGE_BENCH=1 pnpm exec vitest run --project node --silent=false src/core/knowledge/workload.test.ts`
for the full local workload. It uses temporary SQLite, FTS5, sqlite-vec, real parsing workers
and deterministic provider vectors. The 100-page PDF is synthetic. This fixture measures
pipeline costs separately from the pinned local model and the four-core release benchmark.

### Local ingestion and hybrid search (R395)

After `pnpm build`, set `KODA_INFERENCE_CACHE` to a verified offline model cache and run
`KODA_KNOWLEDGE_BENCH=local pnpm exec vitest run --project node --silent=false --reporter=verbose src/core/knowledge/workload.test.ts`.
The test starts with a migrated temporary workspace and stored consent, opens the cached
E5 model read-only and fails if a download or provider embedding is attempted.

- Generate [the B14 report](../../../src/core/knowledge/workload-data.ts) in memory. Each of its
  100 pages has text and a generated chart. A test pins the SHA-256 of the 20,000,000 bytes.
  Time `knowledge.addFiles` through the last ingestion job and pending embedding work, including
  model startup. Exclude generating and uploading the file and the initial cache check. Require
  every page marker in the indexed text and one 384-value vector per chunk. Observe synchronous
  writer calls including commit. Count inserted rows after each call, outside its timer.
- In another workspace seed 1,000 documents of 100 chunks each for one agent. Reuse vectors
  only for identical text and heading pairs across documents. The built E5 worker encodes
  1,000 distinct passages before timing. Measure the full `knowledge_search` call for 33
  distinct queries, including query encoding, worker ranking and result assembly. Require
  both FTS and vector matches every time. Report the first query separately, then nearest-rank
  p95 of 32 warm queries. Run the first 20 warm requests again on each ranking channel alone.
  The additional bare partition scan omits document eligibility and is diagnostic only.
- Time an unchanged sync of 5,000 generated Markdown files after initial indexing. This
  exercises the stat check in text-only mode. Upload claims and quota use test adapters.

Baseline on 2026-12-16 with the production code at `9be70a4d`. One complete instrumented
process per platform. Both used the same ARM64 Apple M4 Pro host. Linux ran offline in
Colima with CPU affinity 0–3, verified inside the container. All times are milliseconds.

| Platform                                     |  PDF | Max write | First search | Warm p95 | Worker rank p95 | Re-sync |
| -------------------------------------------- | ---: | --------: | -----------: | -------: | --------------: | ------: |
| Darwin 27.2.0, 14 CPUs, 48 GiB, Node 26.10.0 | 7595 |      9.03 |       164.56 |    93.84 |           89.00 |     170 |
| Linux 6.8.0, 4 CPUs, 11.7 GiB, Node 24.24.0  | 9654 |      9.78 |       161.29 |   106.03 |           98.03 |     400 |

Both indexed all 103 chunks in embedding batches of up to 64 and a single chunk insert
batch. Both missed the search and write budgets. The slowest of 15 writes added vectors.
The p95 times for lexical ranking, vector ranking and the isolated partition scan were
2.12, 88.22 and 26.53 ms on Darwin and 2.45, 98.86 and 38.38 ms on Linux. These are
development measurements. Windows and concurrent streaming and report queries in B14
remain separate release checks.

The first repeat used the same setup after the scoped candidate check (R399) and
transaction-local statement reuse (R400).

| Platform |  PDF | Max write | First search | Warm p95 | Worker rank p95 | Re-sync |
| -------- | ---: | --------: | -----------: | -------: | --------------: | ------: |
| Darwin   | 7598 |      9.22 |       118.37 |    50.25 |           45.41 |     171 |
| Linux    | 9817 |     10.85 |       114.64 |    60.14 |           54.35 |     398 |

All 33 searches on both hosts had lexical and vector matches. The worker's vector-only
p95 fell to 43.30 ms and 56.37 ms respectively. The Linux search still exceeded 60 ms.
Both platforms exceeded the 8 ms ingestion bound on a vector write. The separate
5,000-file initial import also had one 9.36 ms maximum on Linux.

For the real storage ledger set `KODA_KNOWLEDGE_BENCH=accounted` in the same command.
This includes the initial usage scan of a separate temporary output folder, in-transaction
charges and change notifications. Check that the measured knowledge bytes equal the PDF
plus indexed UTF-8 text plus 384 float32 values per chunk. The upload claim is still a
test adapter. The timer covers commit and all synchronous callbacks. The test also records
time from the end of the writer body to the first after-commit callback.

After switching the worker to the L02 reader settings (R414) and grouping consecutive
knowledge charges in each writer transaction (R401), the measured values were

| Platform |   PDF | Max write | First search | Warm p95 | Worker rank p95 | Re-sync |
| -------- | ----: | --------: | -----------: | -------: | --------------: | ------: |
| Darwin   |  7601 |      8.40 |       109.46 |    31.98 |           27.40 |     169 |
| Linux    | 10184 |     16.93 |       109.58 |    44.99 |           39.04 |     387 |

Both met the search, ingestion time and re-sync budgets. Each exceeded 8 ms while
publishing the first eight cached vectors. The commit occupied 6.44 ms on Darwin and
14.10 ms on Linux. The next 64 vectors took 1.18 and 1.08 ms including commit.

A trial with 256-vector knowledge blocks and a 257-candidate tie window met the four
budgets on Darwin. It missed search and write on Linux, where even the separate
5,000-file initial import had a maximum write of 8.90 ms.

| Platform |   PDF | Max write | First search | Warm p95 | Worker rank p95 | Re-sync |
| -------- | ----: | --------: | -----------: | -------: | --------------: | ------: |
| Darwin   |  7897 |      7.08 |       134.28 |    52.98 |           48.09 |     182 |
| Linux    | 10018 |      8.44 |       143.20 |    80.52 |           74.43 |     435 |

A Linux trial with 128-vector blocks and 129 candidates reduced the maximum PDF write
to 6.50 ms. Warm p95 remained over budget at 68.82 ms. The PDF took 10,770 ms,
the first search 144.27 ms, ranking p95 62.35 ms and re-sync 445 ms. One of the
10,009 initial folder writes reached 53.98 ms.

With 192 vectors per block and two pages of candidates plus a sentinel, the results were

| Platform |   PDF | Max write | First search | Warm p95 | Worker rank p95 | Re-sync |
| -------- | ----: | --------: | -----------: | -------: | --------------: | ------: |
| Darwin   |  7875 |      7.56 |       130.47 |    41.04 |           35.65 |     176 |
| Linux    | 10373 |      6.83 |       126.92 |    55.58 |           49.20 |     401 |

Including the first search, the nearest-rank p95 over all 33 calls was 41.23 ms on
Darwin and 56.11 ms on Linux. All 103 vectors and their storage charges matched a fresh
recount. These runs use a single agent with no item selection. The case with more than 4,096
tied rows tests ordering and visibility separately from the timing fixture.

The initial folder import recorded a maximum write of 4.39 ms on Darwin and
13.61 ms on Linux. The Linux maximum exceeds 8 ms, so the measurements do not
establish that bound across all ingestion workloads.

### Bounded chunk writes and OCR (R494, R505)

The 32-row append limit reduced the slowest measured PDF write from 8.19 to 6.27 ms
on Darwin and from 8.77 to 8.04 ms on Linux. The four-CPU Linux guest also had
an 8.12 ms write on initial folder import. Keep the 8 ms requirement open for M11.
The 100-page PDF took 8.56 / 10.71 seconds, warm hybrid search p95 took 40.45 /
59.24 ms and unchanged-folder re-sync took 185 / 407 ms.

With a generated 150 dpi bilingual page, first recognition took 285.95 / 316.08 ms
and warm OCR p95 took 49.45 / 54.89 ms. Keep the 60 s per-page limit. The four-CPU
guest processed 539.75 passages/s with OCR and 554.03 without it. Peak sampled
whole-process RSS was 959.41 / 916.96 MB including recognition. Isolate the worker
before assessing its memory allowance. See [sampling and input hashes](../../testing/verify-log.md#m4-memory-and-knowledge-measurements-2026-12-16).

## 9. UI mapping

On desktop and in the browser, check the entire selection before reading any
bytes, consuming a grant or starting an upload. Reject the selection with a
localized explanation if it contains more than 200 files or any file exceeds
100,000,000 bytes. Both limits are inclusive. The separate L14 limit of 20
pending uploads per principal still applies. On failure release only the new
selection's receipts and keep earlier staged files intact (R539). The quota
warning follows the cancellation replies. Verify each new receipt is gone
and the earlier receipt is usable after this cleanup completes (R786).

The wizard stages files and links. Each uploaded file may carry the same reading options as
`knowledge.addFiles`. Omitted options keep reading off. The wizard validates the choices at
creation and claims the upload in the same transaction (L10 §5.2, R490). Connect a source after creating its agent, once the account is available. The editor shows real ingestion and skipped-file status, supports retry and resolves citations by item and chunk with explicit recovery for missing sources (R362).

The editor and the creation wizard start each selection with image reading and
transcription off (R481). Show the files and sizes before submission. An image needs
local OCR or a connected, enabled image model. An audio or video file needs a working
transcription route. Show the predicted transcription destination only when available
and explain that changes to the agent or provider may change it. Warn about provider
processing and potential charges before adding the files and again at creation review.
A local OCR selection waits for the verified files to be available offline. Cancelling
the selection does not authorize a download, indexing or a later file selection.
The Core verifies each upload and validates model access again on submission.

In the documents dialog, display the translated state beside each title. Use the
corresponding error translation for a known knowledge or upload reason and a neutral
“Reason unavailable” for an unknown reason. Keep the document visible in either case (R487).

The chat composer offers indexed items of its lead agent in the attachment menu. Selecting
one inserts an editable `[<knowledge id>]` reference. It sends nothing on selection. The title
is an untrusted display label, so neither the title nor a document excerpt becomes part of
the user's instructions (R385).

| Screen / type                       | Fed by                                                                     | UI change required                                                                                                                                                                                                                                                            |
| ----------------------------------- | -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `KnowledgeBlock` add file / link    | `knowledge.addFiles`, `addLink` (uploads via L14)                          | `lib/knowledge.ts` mock helpers (`fileItem`, `linkItem`, `sourceItem`, `advanceIndexing`, `isFresh`) replaced by Core items and change-feed progress                                                                                                                          |
| Source tiles                        | `knowledge.sources`                                                        | every brand stays, plus GitLab and Bitbucket; a tile with `needs` opens the matching L16 step (connect, API key, own app, administrator consent)                                                                                                                              |
| `ConnectSourceDialog`               | `knowledge.sourceBrowse`, `knowledge.connect`, `knowledge.updateSelection` | real entries instead of `sourcePicks`; item counts from the source; a change starts from the picks of `knowledge.get`, at the account of the item, and keeps the picks that another window added (R5615)                                                                      |
| Documents dialog                    | `lastSyncedAt`, `nextSyncAt` of `knowledge.get`                            | when the source was read and when it is read again; nothing for an upload (R5641)                                                                                                                                                                                             |
| Row status / Retry / remove         | status mapping §4.1, `retry`, `remove`                                     | row shows warnings ("12 files skipped", "no text layer") and "Syncing…" during `syncing`                                                                                                                                                                                      |
| New: folder and repo add            | `addFolder`, `addRepo`                                                     | "Add folder" and "Add repository" actions in the block (desktop only)                                                                                                                                                                                                         |
| Model or Knowledge section          | `agents.update { knowledgeAutoInject }`                                    | new switch "Use knowledge automatically"                                                                                                                                                                                                                                      |
| Row menu (media reading, host copy) | `knowledge.setMediaReading`, `knowledge.setHostCopy`                       | Offer an explicit local reread for unchanged settings. Use Save for a change. Show "Read text in images" (off / on this computer / with a model) and "Transcribe audio and video" switches with the estimate; "Copy to hosts" on items of agents with installed automations   |
| Row menu                            | `knowledge.setUntrusted`, `knowledge.resume`                               | new: "Treat as untrusted" switch (shown on uploads and folders; links, repos and sources are always untrusted); Resume with the estimate on paused rows; "Contains files written after untrusted content" with the files and their "Clear mark" (`guardrails.clearFileTaint`) |
| Chat `sources` block                | §5.7                                                                       | handle `koda://knowledge/…` URLs; entries gain `ref`                                                                                                                                                                                                                          |
| `ContextUsage.knowledge`            | L07 from §5.6 and tool results                                             | —                                                                                                                                                                                                                                                                             |
| Storage meter                       | L10 §5.7                                                                   | —                                                                                                                                                                                                                                                                             |

Chat keeps the source marker alongside the title. A local citation opens the referenced
`knowledge.chunk` on demand. Document ids and chunk numbers belong to different sequences.
A missing, malformed or ambiguous chunk reference stays visible as an unavailable source.
Only HTTP(S) links without embedded credentials can leave the app from this list.

`KnowledgeItem` gains `warnings?: MessageRef[]`, `skippedCount?`, `lastSyncedAt?`, `syncing?`,
`untrusted: boolean`, `paused?: { reason, tokens, costMicro | null, purpose?, modelId?, estimateId?, pages?, durationMs? }`, `readImages`,
`transcribeMedia`, `hostCopy`, `taintedFiles: number` (documents with a `tainted_files` mark, §7),
`needs?: 'connect'` (account removed, §6). `KnowledgeSourceBrand` gains `gitlab` and `bitbucket`.

## 10. Acceptance criteria

R1940. For Notion, exercise the desktop connection stream and knowledge commands
against the same offline OAuth authority and MCP peer. Check identity, account
reuse and reviewed tools before browsing. Verify that a disabled scope or
removed account prevents dispatch, and that a failed refresh preserves the
last indexed text. Count actual peer reads as well as checking the item view.

All criteria run in the `node` Vitest project on `linux-ci` with the fake clock and fake embedder
unless tagged otherwise (core#42).

1. A DOCX, a PDF with text, an HTML page and a CSV each become Markdown and chunks of 400–800 tokens
   with heading paths; no chunk splits a code fence.
2. With reading off, a PDF without text fails with `knowledge.empty`; one with some image-only pages
   is indexed with `knowledge.no_text_layer`. With `read_images = 'local'` (fake OCR engine) the
   image-only pages are indexed with `(recognised)` heading paths; with `model` (fake vision model)
   the same, with one ledger row per page and `purpose = 'ocr'`, and a 300-page file pauses for
   confirmation first.
3. Uploading an image as knowledge with reading off returns `knowledge.needs_reading`; with reading
   on it is indexed. An audio file with `transcribe_media` and a fake transcription provider is
   indexed in 10-minute sections.
4. Re-syncing an unchanged folder makes zero converter and zero embedding calls.
5. Changing one paragraph of a 50-chunk document re-embeds only the changed chunks (fake embedder
   call count).
6. Duplicating an agent with indexed knowledge makes zero embedding calls.
7. A link returning 304 updates `last_synced_at` and nothing else.
8. Daily sync runs once per item per 24 h under a fake clock, and due items run after boot.
9. `knowledge_search` for agent A never returns agent B's chunks.
10. Auto-injection adds at most 6 chunks / 4 000 tokens. Snippets from a link item taint the run;
    snippets only from an uploaded file leave the run untainted but set the "exposed" flag, so a
    `remember` afterwards asks; the same upload with "Treat as untrusted" on taints the run. With
    the setting off, no chunks are injected and the run is neither tainted nor exposed.
11. The final message of a run that used knowledge carries one `sources` block with at most 8
    distinct documents; with `[k2]` in the text, only `k2`'s document is listed.
12. Removing an item leaves no chunks, FTS rows, vectors or docs, and releases its blob ref.
13. A redirect to `127.0.0.1` or a private range fails without fetching.
14. A folder containing a symlink to `~/.ssh` indexes nothing from it.
15. Killing the ingest worker mid-item retries the job and finishes with no duplicate chunks; a
    Core restart with a `leased` job returns it to `queued` at boot and it completes.
16. `knowledge.sources` lists every brand: `google-drive` and `dropbox` as `native` with
    `needs: 'connect'` until an account exists; `onedrive` as `native` with `needs: 'byo-app'`; with a
    fake Notion MCP server lacking a fetch tool, `notion` is `api` with `needs: 'api-credential'`,
    and after a fake API credential is added `connect` indexes pages through the REST API.
    `connect` for a brand with `needs` returns `knowledge.source_unavailable` with that `needs`.
17. A daily sync of a Notion item whose fake MCP fetch returns unchanged pages makes zero embedding
    calls; one changed page re-embeds only that page's changed chunks.
18. A 401 from a connector fails the item with `integrations.account_expired` and raises one inbox item.
19. `addRepo` with `ext::sh -c …`, `file://…` or `ssh://…` returns `knowledge.repo_scheme`; a ref
    `--upload-pack=x` returns `git.invalid_ref`; a local-path repo whose `.git/config` sets
    `core.fsmonitor` to a marker script is indexed without the marker running.
20. With a fake provider space, adding a folder estimated at 1.2M embedding tokens pauses the item
    with reason `confirm` and makes no embedding call; `resume` with confirmation of the displayed estimate embeds;
    with the workspace-month budget nearly spent, the next batch pauses the item with reason
    `budget`.
21. An ingest job registers `sync_jobs` row `knowledge:<itemId>` and moves it through running,
    success and failure with one `sync_job.changed` per change. The row of an upload goes when its
    ingest ends, also after a failure, which the item shows and can retry.
22. On a host run with the link down (fake link) and no knowledge copy, `knowledge_search` returns
    `host.home_unreachable` with `retryable: true` and the run continues; a run of an automation
    installed with `copyKnowledge` finds a copied item's chunk and none of an item without
    `host_copy`.
23. `knowledge.setUntrusted { untrusted: false }` from a `device:` principal returns
    `rpc.forbidden`.
24. A Google Drive item (fake Drive API) indexes a picked folder, exports a Google Doc as HTML, and
    a sync with an unchanged page token makes zero converter calls; a changed file re-embeds only
    its changed chunks.
25. An external-instruction run of an agent with `external_knowledge = 0` has no `knowledge_search`
    tool and no injected chunks; with it on it has both: the tool, and chunks injected for a
    matching trigger message, each wrapped as untrusted content (work4#17).
26. File-taint mark (work5#3): a tainted run writes `notes.md` into a folder that is a
    `local-folder` item of the same agent (L09 records the `tainted_files` mark); after the next
    sync a run that receives a chunk of `notes.md` (search or injection) is `tainted`, and the item
    shows `taintedFiles = 1`; a chunk of another file of that folder leaves the run untainted
    (exposed only). After `guardrails.clearFileTaint` on the file and `syncNow`, the same chunk no
    longer taints, with zero embedding calls. The same holds for a tainted fake-CLI run (no Koda
    file tool) whose `notes.md` in its output folder is found by L14's CLI-runtime scan: the scan
    records the mark, and after the sync the chunk taints.
27. Uploaded archives (§5.2 "Archives"): an uploaded zip with an entry `../x`, and one with a 200:1
    entry, is refused under L10 §5.9's limits and nothing is written outside the worker's staging; a
    `local-folder` item whose `.kodaignore` lists `secret/` and `*.log` indexes neither, and a
    `.gitignore`d file is skipped too.
28. `knowledge.addFiles` with two uploads, one whose blob equals an existing item's, adds the other
    and lists the first in `skipped` with `knowledge.duplicate` and the existing id.
29. `integration.account_removed` for the account of a Notion item keeps its chunks searchable,
    sets no further sync job (fake clock past 24 h) and reports `needs: 'connect'`.
30. `knowledge.addFolder` with a plain `path` is refused by the schema; with a grant minted for
    another client it returns `path.grant_invalid`; with a grant from `os.pickFolder` it adds the
    folder.
31. An item created by an agent import has `force_taint = 1`; a run receiving its chunk is
    `tainted`; `setUntrusted { untrusted: false }` at `local-desktop` makes the next such run only
    exposed.

## 11. Open contract additions

Everything below is in the code since the freeze of M11 (checked name by name on 31 December 2026). The
list stays as the record of where each part came from. What could not be verified against a vendor or a
real machine is in `docs/testing/verify-log.md`. A new request goes here until its owner has taken it.

Satisfied and removed: L24b (knowledge copy in the install, L24b
§5.33.4; `home.*` inputs, L24b §3.2), L01 (`accessFor`, L01 §3.2, declared in §3.2 here), L07
and L09 (knowledge per `external_knowledge`, L07 §5.1, L09 §5.6.1), and the OCR engine decision
(ADR 0005). Open:

- **L16 M0 spike** (`m5-verify`): record the exact search and fetch tool names of the Notion and
  Confluence MCP servers that §5.1 calls, and the native read operations and fields of the
  `google` Drive, `dropbox` and `microsoft` connectors; this document names them in §5.1 from
  `docs/research/integrations/<id>.md` when the spike reports. Owner: L16 spike, then L13.

### Contracts (coordinator, at the owning milestone)

- Views (R18): `KnowledgeItem` additions of §9; `knowledgeSources` list driven by
  `knowledge.sources`; error codes `knowledge.source_unavailable` (replaces
  `knowledge.source_hidden`), `knowledge.needs_reading`, `knowledge.ocr_model_invalid`; ledger
  purpose `ocr` (L21); message keys `agents.external_knowledge_risk`,
  `knowledge.contains_tainted_files`; `KnowledgeItem.taintedFiles`.
- Review 06: `knowledge.addFiles` output `{ items, skipped }`; `knowledge.addFolder` and
  `knowledge.addRepo` take `grant` instead of `path` (error `path.grant_invalid`);
  `KnowledgeItem.needs`; message key `knowledge.reconnect_account` ("Connect an account to keep
  this in sync").
- The embedder uses Tesseract.js 7.0.0 with its 7.0.0 WebAssembly core and the pinned English
  and Portuguese trained data (§5.2.1, ADR 0005).
