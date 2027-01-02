# L11 — Memory

## 1. Purpose and scope

Memory is durable notes that survive sessions. This document owns: the two scopes (`agent` and
`workspace`), the four kinds, writes by the agent through tools (with the `memory` chat block and
provenance) and by the user on the Memory section, what enters the context (pinned entries always,
the rest by hybrid retrieval), deduplication and periodic consolidation, the taint and approval
rules for agent-initiated writes, disabling memory, forgetting, limits, and the **embedding spaces**
(model versioning and re-embedding) that memory and knowledge (L13) share.

Not covered: tool schemas and registration (L08), where memory sits in the prompt and its token
accounting (L07), approval mechanics, taint tracking and the unattended policy (L09), the knowledge
index (L13), the remote-host link (L24b).

Screens served: the editor's Memory section, the editor preview ("memory" line), the Danger zone
"Reset memory", the chat `memory` block, the `memory` category of `ContextUsage`.

## 2. Data model

**`memories`**

| Column                                                  | Type                             | Null | Default    | Notes                                                                                                                                                                     |
| ------------------------------------------------------- | -------------------------------- | ---- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `seq`                                                   | INTEGER PK AUTOINCREMENT         | no   |            | stable integer key for FTS and vector tables; an explicit `INTEGER PRIMARY KEY` so `VACUUM` and `VACUUM INTO` never renumber it (work#14)                                 |
| `id`                                                    | TEXT UNIQUE                      | no   |            | `mem_<ulid>`; the id every contract and other table uses                                                                                                                  |
| `scope`                                                 | TEXT                             | no   |            | `agent` \| `workspace` (CHECK)                                                                                                                                            |
| `agent_id`                                              | TEXT FK→agents ON DELETE CASCADE | yes  |            | required when `scope = 'agent'`, NULL otherwise (CHECK)                                                                                                                   |
| `kind`                                                  | TEXT                             | no   |            | `fact` \| `preference` \| `project` \| `feedback`; workspace scope allows `fact` \| `preference` only                                                                     |
| `title`                                                 | TEXT                             | no   |            | 1–120 chars                                                                                                                                                               |
| `content`                                               | TEXT                             | no   |            | 1–4 000 chars                                                                                                                                                             |
| `source`                                                | TEXT                             | no   |            | `user` \| `agent` \| `import` (§5.11)                                                                                                                                     |
| `pinned`                                                | INTEGER                          | no   | 0          |                                                                                                                                                                           |
| `status`                                                | TEXT                             | no   | `'active'` | `pending` \| `active` \| `rejected`                                                                                                                                       |
| `content_hash`                                          | TEXT                             | no   |            | sha256 of normalised `kind + title + content` (§5.4)                                                                                                                      |
| `tainted`                                               | INTEGER                          | no   | 0          | written by a tainted run, or imported (§5.11)                                                                                                                             |
| `reviewed_at`                                           | INTEGER                          | yes  |            | when a person accepted this text (approval of a pending write, import review, Memory review); a tainted entry with `reviewed_at` null taints the session it enters (§5.5) |
| `author_agent_id`                                       | TEXT                             | yes  |            | agent that wrote it (also for workspace scope)                                                                                                                            |
| `run_id`, `session_id`, `conversation_id`, `message_id` | TEXT                             | yes  |            | provenance (agent writes)                                                                                                                                                 |
| `approval_id`                                           | TEXT                             | yes  |            | `apr_…` when the write needed approval                                                                                                                                    |
| `use_count`                                             | INTEGER                          | no   | 0          | times retrieved into a context                                                                                                                                            |
| `last_used_at`                                          | INTEGER                          | yes  |            |                                                                                                                                                                           |
| `consolidated_at`                                       | INTEGER                          | yes  |            |                                                                                                                                                                           |
| `created_at` / `updated_at`                             | INTEGER                          | no   |            |                                                                                                                                                                           |

Indexes: `ix_mem_agent (agent_id, status, pinned DESC, updated_at DESC)`,
`ix_mem_ws (scope, status, pinned DESC, updated_at DESC)`,
`ux_mem_hash (coalesce(agent_id,''), scope, content_hash)` UNIQUE among `status IN ('active',
'pending')`, and the non-unique `ix_mem_hash_all (coalesce(agent_id,''), scope, content_hash)`
that the duplicate lookup of §5.2 step 2 uses across every status (work#32).

**`memory_revisions`** — `memory_id` FK CASCADE, `rev` INTEGER, `title`, `content`, `kind`,
`changed_by` (`user`\|`agent`\|`consolidation`), `run_id` NULL, `at`. PK (`memory_id`,`rev`). Kept 30
days, max 20 per entry.

The positive `rev` identifies the old text shown to a particular window (R521,
[ADR 0049](../../adr/0049-memory-revision-identities.md)). Retention removes text, never
reassigns its number. Store the last number in `kernel_meta` under
`memory.revision.<id>`. Create the counter at zero with a new or imported entry,
advance it in the same transaction as each revision and delete it on hard removal.
The simulator allocates from the latest recorded revision before applying the age filter.

Keep existing numbers. On upgrade, respect both surviving revisions and the largest
number removed by a sweep. If a legacy entry has neither a counter nor any history,
use its last update time in milliseconds, at least one, as the starting floor.
Already discarded numbers cannot be reconstructed from such a database. Restore
only a retained revision of that entry. An expired selector returns
`memory.not_found` without changing the current text.

**`memories_fts`** — FTS5 external-content table over (`title`, `content`), `content='memories'`,
`content_rowid='seq'`, tokenizer `unicode61 remove_diacritics 2`; maintained by triggers.

**`embedding_spaces`** (shared with L13)

| Column                                     | Type      | Notes                                                                                                  |
| ------------------------------------------ | --------- | ------------------------------------------------------------------------------------------------------ |
| `id`                                       | TEXT PK   | `ems_<ulid>`                                                                                           |
| `kind`                                     | TEXT      | `local` \| `provider`                                                                                  |
| `provider_id`                              | TEXT NULL | `prv_…` when `kind = 'provider'`                                                                       |
| `model`                                    | TEXT      | e.g. `intfloat/multilingual-e5-small@q8`, `text-embedding-3-small`                                     |
| `model_revision`                           | TEXT      | local: file sha256; provider: API model id + date first used                                           |
| `dimensions`                               | INTEGER   | 128–3 072                                                                                              |
| `recall_floor`                             | REAL      | minimum cosine for a vector hit to count (§5.6); from the model's embedding profile, 0.35 for e5-small |
| `vector_only_floor`                        | REAL      | minimum cosine for a hit found only by vector to be recalled; profile value, 0.5 for e5-small          |
| `normalized`                               | INTEGER   | vectors are L2-normalised before storage (always 1)                                                    |
| `state`                                    | TEXT      | `building` \| `active` \| `retired`                                                                    |
| `paused_reason`                            | TEXT NULL | `confirm` \| `budget` while a `building` provider space waits (§5.9)                                   |
| `created_at`, `activated_at`, `retired_at` | INTEGER   |                                                                                                        |

At most one `active` and one `building` space at a time.

The writer and the isolated retrieval worker use the same bundled extension loader and version
probe (L02). The worker opens the workspace database read-only with the query-only reader
settings in L02 §5.2 (R414). Its 16 MiB page cache and optional mapping of up to 256 MiB
serve the same queries when SQLite disables mapping. The worker sees the latest committed
snapshot on each new search. Windows closes the reader before sending a result or error
so the worker cannot block replacement or cleanup (R444). On platforms that can replace
an open file, the worker reuses the mapped connection while the device and inode match.
It discards the connection after a failure or a change of identity (R455). Each search
still uses its own read transaction.

**`vec_memory_<ems>`** — `sqlite-vec` `vec0` table per space: `rowid` = `memories.seq`,
`embedding float[<dimensions>]`, partition key `agent_key TEXT` (`agent_id` or `'ws'`).

Knowledge and memory retain the same float32 representation and distance measure.
For the allocation size of new knowledge tables and deterministic cutoff ties,
see [L13 §5.5](L13-knowledge.md#55-retrieval) (R415).

Projection: the `memory` preview inside the `Agent` view (L10 §5.6).

## 3. Contract

### 3.1 Queries

| Name                     | Input                                                                                                                                         | Output                                                                                                | Principal      | Errors             |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | -------------- | ------------------ |
| `memory.list`            | `{ agentId?, scope: 'agent'\|'workspace'\|'both' = 'both', kind?, query?, status?: 'active'\|'pending' = 'active', cursor?, limit≤100 = 50 }` | page of `MemoryEntry` (pinned first, then `updatedAt` desc; with `query`, FTS rank)                   | remote-allowed | `agent.not_found`  |
| `memory.get`             | `{ id }`                                                                                                                                      | `MemoryEntry & { provenance, revisions }`                                                             | remote-allowed | `memory.not_found` |
| `memory.counts`          | `{ agentId }`                                                                                                                                 | `Record<kind\|'all', number>` + `pinned`, `pending`                                                   | remote-allowed | —                  |
| `memory.embeddingStatus` | `{}`                                                                                                                                          | `{ active: EmbeddingSpaceInfo \| null, building: { progress } \| null, mode: 'hybrid'\|'text-only' }` | remote-allowed | —                  |

`MemoryEntry` gains `scope`, `status`, `tainted` and `provenance?: { conversationId, messageId,
agentId }` (UI change, §9). `memory.embeddingStatus` also returns `download: 'not-asked' |
'accepted' | 'declined'` and, for a paused build, `paused: { reason, tokens, costMicro | null }`.
When the local model host is present it includes `assets.e5` and `assets.ocr` with manifest
`bytes`, `received` bytes, `ready`, `downloading` and an optional integrity or download failure
code. No transport URL, file path or provider diagnostic is part of this result.

### 3.2 Commands

| Name                         | Input                                                                                                                | Output                                | Principal      | Errors                                                                                                                     |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `memory.create`              | `{ scope, agentId?, kind, title, content, pinned? }`                                                                 | `MemoryEntry`                         | remote-allowed | `memory.invalid`, `memory.limit_reached`, `memory.pin_limit`, `memory.duplicate` (returns existing id in params)           |
| `memory.update`              | `{ id, patch: { title?, content?, kind?, pinned?, reviewed?: true } }` (`reviewed` sets `reviewed_at`, §5.5)         | `MemoryEntry`                         | remote-allowed | `memory.not_found`, `memory.invalid`, `memory.pin_limit`                                                                   |
| `memory.delete` (forget)     | `{ ids: ID[] }` (≤ 200)                                                                                              | ok                                    | remote-allowed | `memory.not_found`                                                                                                         |
| `memory.clear`               | `{ agentId, confirmName }`                                                                                           | `{ deleted }`                         | local-only     | `agent.confirm_mismatch`                                                                                                   |
| `memory.restoreRevision`     | `{ id, rev }`                                                                                                        | `MemoryEntry`                         | remote-allowed | `memory.not_found`                                                                                                         |
| `memory.consolidateNow`      | `{ agentId }`                                                                                                        | `{ merged, removed }`                 | remote-allowed | `memory.busy`                                                                                                              |
| `memory.setEmbeddingModel`   | `{ kind: 'local' } \| { kind: 'provider', providerId, model, confirmEstimate?: boolean } \| { kind: 'none' }`        | `EmbeddingSpaceInfo` or null for none | local-only     | `model.unavailable`, `embedding.model_unsupported`, `embedding.confirm_required` (params `tokens`, `costMicro` or unknown) |
| `memory.acceptModelDownload` | `{}`                                                                                                                 | `EmbeddingSpaceInfo`                  | local-only     | —                                                                                                                          |
| `memory.resumeEmbedding`     | `{ confirmEstimate: true, expectedSpaceId?: ems }`                                                                   | `EmbeddingSpaceInfo`                  | local-only     | `embedding.nothing_paused`                                                                                                 |
| `memory.reviewImported`      | `{ ids: ID[] (≤ 200), action: 'accept'·'reject', pin?: ID[] }` (imported entries waiting in the review queue, §5.11) | `{ accepted, rejected }`              | local-only     | `memory.not_found`, `memory.pin_limit`                                                                                     |

Approving or rejecting a pending write is an approval answer (L09 `approvals.answer`, kinds
`memory.write` and `memory.delete`, R23); this document defines what each answer does (§4.1).

Enabling or disabling memory is `agents.update { memoryEnabled }` (L10).

### 3.3 Tools (semantics; schemas registered in L08)

| Tool            | Input                                                                            | Result                                                                                   | Risk class |
| --------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ---------- |
| `remember`      | `{ title, content, kind, scope: 'agent'\|'workspace' = 'agent', pin?: boolean }` | `{ memory_id, status: 'saved'\|'updated'\|'pending_approval'\|'duplicate'\|'deferred' }` | `write`    |
| `memory_search` | `{ query, limit = 8 (1–20), kind?, scope? }`                                     | `{ items: { memory_id, title, content, kind, scope, updatedAt }[] }`                     | `read`     |
| `forget_memory` | `{ memory_id }`                                                                  | `{ status: 'deleted'\|'pending_approval'\|'deferred' }`                                  | `delete`   |

Agents cannot unpin or edit user-authored entries, and they never pin by themselves: pinned memory
is injected into every future prompt, so a person decides what is pinned (R10). An agent may
**request** a pin (R67) with `remember { pin: true }`: it always becomes a `memory.write` approval
whose card shows "Pin: this note will be in every future prompt", whatever the run's taint, mode or
rules (§5.2 step 3a); it is never automatic. The three tools are not offered when the user turned
the agent's memory off. For a run whose instruction source is `external` (L09 §5.6) they follow the
agent's `external_memory` opt-in (L10 §2, §5.5 here): `memory_search` is offered with `pinned-and-recall`
and searches only what that run may see; `remember` and `forget_memory` are offered whenever the
agent's memory is on and always ask (§5.2 step 3b).

**Host runs (R29, R70 4).** On a run executing on a remote-core host, the three tools and the
run-start recall call back to the desktop through `home.memory.*` (L24b §5.19, inputs `{ rootRunId,
runId, callId }`); pinned memory travels in the run bundle. Run-start recall is `home.memory.search`
with `start: true`: the desktop recalls with the space and the floors of §5.6 and answers the texts
alone, and the host waits at most 5 s for it (R5130). While the Core link is down:
`remember` and `forget_memory` are **deferred** (L18 §5.13.5): the model receives
`{ memory_id: null, status: 'deferred' }`, and at the next link the call is replayed with its
`callId` and decided by §5.2 then, with the caller's recorded provenance (R77, R79): the taint,
instruction source, effective mode and chain depth the host stored with the call, taint being the
stricter of the recorded and the desktop-known value (L24b §5.19, replayed at §5.28 step 6); so a tainted autonomous run's
deferred `remember` becomes a `memory.write` approval with the taint sources shown; `memory_search`
answers from the memory snapshot when the run has one (installed automations, §5.10), else fails with
the retryable `host.home_unreachable`; run-start recall uses the snapshot or is skipped.

### 3.4 Streams

None. Lists refresh through change-feed topics `memory:agent:<agentId>` and `memory:workspace`.

### 3.5 Domain events

Names follow L18 §2.6 (work#23).

| Event                                                                                                                     | Persisted     | Payload                                         | Consumers                                           |
| ------------------------------------------------------------------------------------------------------------------------- | ------------- | ----------------------------------------------- | --------------------------------------------------- |
| `memory.written`                                                                                                          | yes           | `{ memoryId, agentId?, scope, source, status }` | `activity` (L10)                                    |
| `memory.updated`, `memory.deleted` (`ids`, `by`), `memory.cleared` (`count`), `memory.consolidated` (`merged`, `removed`) | no (bus only) | ids, counts                                     | change feed                                         |
| `embedding.space_building`, `embedding.space_activated`                                                                   | no (bus only) | `{ spaceId }`                                   | L13 backfill, change feed, status (L22 `sync_jobs`) |
| `embedding.space_paused` (`reason`)                                                                                       | yes           | `{ spaceId, reason }`                           | `inbox` (L25 `notice`), status (L22)                |

Consumed: `approval.resolved` (pending writes, L09); `provider.disconnected` (L04, bus only; the
provider embedding space falls back, §5.9). Agent delete
reaches this module as the `memory.clear` port call of L10 §5.4, not as an event.

## 4. State machines

The Core shares a single local index worker and memory owner between RPC and context
assembly (R378). Recover consented assets before accepting work. Apply each approval
to its exact pending card in the deciding transaction, including the previous id on
edits. Clear run-local recall after terminal commit. Drain consolidation before closing
the shared embedding worker. Safe mode starts neither background job.

### 4.1 Memory entry

| From \ Event                                    | approve (user)                                                                                                 | reject (user) | approval expires (system) | update (user)                              | delete/forget | consolidation merge (system)                               |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------- | ------------------------- | ------------------------------------------ | ------------- | ---------------------------------------------------------- |
| (new, untainted agent write to own agent scope) | → `active` directly                                                                                            |               |                           |                                            |               |                                                            |
| (new agent write needing approval)              | → `pending`                                                                                                    |               |                           |                                            |               |                                                            |
| (new user write)                                | → `active` directly                                                                                            |               |                           |                                            |               |                                                            |
| (imported entry, §5.11)                         | → `active` with `reviewed_at` when accepted in the import review, else → `pending` (no approval; review queue) |               |                           |                                            |               |                                                            |
| `pending`                                       | `active`                                                                                                       | `rejected`    | `rejected`                | `pending` (user may edit before approving) | removed       | —                                                          |
| `active`                                        | —                                                                                                              | —             | —                         | `active` (+ revision)                      | removed       | `active` (survivor, + revision) or removed (merged source) |
| `rejected`                                      | —                                                                                                              | —             | —                         | —                                          | removed       | —                                                          |

When editing a pending proposal with a live decision, replace that decision in the same
transaction. Mark the original as superseded and show the updated text in a fresh decision.
An answer to the old card cannot approve the edited content. The memory block optionally
records its `approvalId` to identify the exact proposal across revisions and retries.

The edited proposal belongs to the user and retains the original taint. After a
refresh, accept or reject it using the replacement approval id in its provenance,
regardless of authorship. A pending import stays independent and uses
`memory.reviewImported` with its own memory id. The simulator follows the same
ownership and decision rules (R538).

If the target has disappeared or a pin request refers to an older version, close only the
matching pending card as rejected in the decision transaction (R458). Keep the title on
that card. The decision records the person's actual answer, even when the stale action no
longer applies. Removing a pending proposal supersedes its decision and rejects its card
in the removal transaction. A replaced card belongs to its new approval. A deleted message
or conversation has no writable card and never blocks removal.

`rejected` rows are purged after 7 days; they exist so the same proposal is not asked again
(the step-2 lookup of §5.2 finds them and the tool returns `duplicate`). They are outside
`ux_mem_hash`, so a person may still save the same text themselves. Pending entries are never
retrieved, injected or counted in limits other than the pending cap. Approving a pending write and
accepting an imported entry set `reviewed_at`; an imported `pending` entry is answered by
`memory.reviewImported` (accept → `active`, reject → `rejected`), not by an approval, and does not
expire.

### 4.2 Embedding space

Check for a candidate under the caller's exact kind, scope and taint constraints
before requesting a query embedding (R390). Apply this check in shared retrieval, including
near-duplicate searches on writes (R457). A comparison needs an active space and at least
one indexed candidate of the same scope, agent and kind. Skip the comparison when either
is missing. The new entry still receives ordinary passage indexing. Automatic recall excludes
pinned rows.
The text-only path runs through the same read-only ranking worker without an
embedding asset. The Node test project builds that worker from its production entry.

| From \ Event        | `setEmbeddingModel` (user)             | `setEmbeddingModel { kind: 'none' }` (user) | backfill complete (system) | backfill fails 3× (system)       | over-threshold rebuild or budget reached (system) | `resumeEmbedding` (user) | newer space activated                 |
| ------------------- | -------------------------------------- | ------------------------------------------- | -------------------------- | -------------------------------- | ------------------------------------------------- | ------------------------ | ------------------------------------- |
| none                | `building`                             | none (nothing to do)                        | —                          | —                                | —                                                 | —                        | —                                     |
| `building`          | old `building` dropped, new `building` | dropped                                     | `active`                   | dropped; previous stays `active` | `building` (paused: `confirm` \| `budget`)        | —                        | —                                     |
| `building` (paused) | old `building` dropped, new `building` | dropped                                     | —                          | —                                | —                                                 | `building`               | —                                     |
| `active`            | (new space `building`)                 | `retired` (tables dropped after 24 h)       | —                          | —                                | —                                                 | —                        | `retired` (tables dropped after 24 h) |

With `kind: 'none'` no space is active afterwards: retrieval runs in `text-only` mode (§5.6), and the
near-duplicate check of §5.2 step 4 does not run.

The local download is not a space state: no space exists until the user accepts it (§5.9).

## 5. Rules and limits

### 5.1 Limits

| Limit                                       | Value                                                |
| ------------------------------------------- | ---------------------------------------------------- |
| Active entries per agent (agent scope)      | 2 000                                                |
| Active workspace entries                    | 500                                                  |
| Pinned per agent / workspace                | 20 / 20                                              |
| Pending entries per agent                   | 50 (further proposals return `memory.limit_reached`) |
| Agent writes (`remember` + `forget_memory`) | 20 per run, 200 per agent per day                    |
| Title / content                             | 120 / 4 000 chars                                    |
| Pinned memory in context                    | 2 000 tokens agent + 1 000 tokens workspace          |
| Recalled memory in context                  | 5 entries, ≤ 1 000 tokens                            |

When pinned entries exceed the token budget, the most recently updated fit first; the rest are
reported in `ContextUsage` as dropped (L07), and the context panel of the chat says how many were left
out. The agent's Memory section does not know which ones fit, because that depends on the run.

### 5.2 Writes by the agent

The L09 decision precedes this table (R320). An ask requires one non-blocking proposal even when
the table would allow an immediate change. Preserve the policy reasons on the card, including
when an edit replaces it. A replay with the same run, call, input and policy uses the receipt.

`remember` executes:

1. Validate fields and limits; a workspace-scope write with a kind other than `fact`/`preference`
   is coerced to `fact`.
2. Normalise (§5.4) and look up the hash in the same scope (and agent) across **every** status
   through `ix_mem_hash_all` (work#32): an `active` or `pending` match returns `duplicate` with
   the existing id and bumps its `updated_at`; a `rejected` match (kept 7 days, §4.1) returns
   `duplicate` without asking again. No new row either way.
3. Decide approval (L09 asks; this table is the memory policy L09 applies). "Exposed" is L09's
   run flag set when knowledge snippets or attachment content entered the run's context, which
   does not taint under R11 but still gates persistent writes (work#15):

   | Scope       | Run tainted or exposed? | Decision                                       |
   | ----------- | ----------------------- | ---------------------------------------------- |
   | `agent`     | no                      | allow → `active`                               |
   | `agent`     | yes                     | ask → `pending` (approval kind `memory.write`) |
   | `workspace` | any                     | ask → `pending` (always, finding 15)           |

   An allow here still needs the base decision in L09 §5.3. In effective
   `ask` even a clean run gets a pending proposal. A mode that the person chose in the chat counts
   there, also above the agent's own (ADR 0208). A clean agent-scope write in effective `auto-edit` can be saved directly (R410).

   Unattended runs (routines, automations, webhooks) follow the same table; their approvals
   expire per L09 §5.14 and expiry means `rejected`.

   3a. **Pin request** (R67). With `pin: true` the decision is always ask (`memory.write`, details
   flag `pin = true`), in every scope, mode and taint state, and no rule or "Always allow" covers it
   (L09 offers Allow once / Deny only). Approved: the entry becomes `active` and `pinned = 1`,
   unless the scope already holds 20 pinned entries (§5.1) when the approval is answered: then the
   answer returns `memory.pin_limit`, the entry becomes `active` with `pinned = 0`, and the
   `memory` block and the decision card say "Saved, not pinned: 20 pinned already".
   Denied or expired: a new entry stays `rejected`; for a duplicate of step 2 (an existing unpinned
   entry), the request concerns that entry, and denial leaves it as it was.

   3b. **Outside instruction.** A run whose `instruction_source` is `external` asks for every
   `remember` and `forget_memory` (`memory.write` / `memory.delete`, details flag `external`), in
   any scope and mode; no rule or "Always allow" covers it, and the entry is `tainted = 1`.

4. Only for a write step 3 allowed (no ask): a write that asked (tainted, exposed, workspace, pin
   or external) always becomes its own entry when approved, and never updates another. Near-duplicate check when an embedding space is active: cosine ≥ 0.92 against active entries of
   the same scope, agent and kind. If the match is `source = 'agent'`, untainted and not pinned,
   the write **updates** that entry (old text to `memory_revisions`, `changed_by = agent`) and
   returns `updated`. If the match is user-authored, or pinned (the user approved that text as
   pinned, §5.2 step 3a, R67), a new unpinned entry is created (agents never overwrite a person's
   words or a text the user pinned) and both are left for consolidation to report (work5#11).
5. Insert with provenance (`run_id`, `session_id`, `conversation_id`, `message_id` of the assistant
   message being produced), `tainted` from the run, `author_agent_id`.
6. Append a `memory` block to the assistant message (L06): `{ type: 'memory', text: title,
memoryId, status: 'saved'|'updated'|'pending'|'rejected', warning?: 'memory.pin_limit' }`.
   A pending write also shows the `decision` block and inbox item from L09. Update the card
   on resolution. Old cards without a status remain readable.

`forget_memory` on an agent-authored entry of the agent's own scope deletes it when the run is
attended and neither tainted nor exposed, and asks (kind `memory.delete`) otherwise. On a
user-authored or workspace entry it always asks. In unattended runs it always asks, because
`forget_memory` is class `delete` and L09 §5.14 makes `delete` ask in every unattended run; L09's
rule wins over this table (work#33).

**Approval identity and replay (R273).** An approval identifies one action and the version of
the text displayed to the person (§4.1). A stale answer cannot pin or delete a changed entry,
restore a deleted entry or activate an edited proposal.

The home Core keeps a receipt for the run and call id in the write transaction. A repeated
delivery returns the recorded result without another change, approval, card or quota charge.
Reusing a call id with different input fails with `idempotency.conflict`. While disconnected the
host retains the call and its recorded provenance until home acknowledges the result. The M4
implementation uses directory metadata for the local queue and receipts. The host transport
owns link authentication, mirror association and delivery at reconnect.

### 5.3 Writes by the user

`memory.create/update/delete` from the Memory section or the "Add memory" dialog: `source = 'user'`,
`status = 'active'`, never tainted, no approval. Editing an agent-authored entry turns its
`source` into `user` (the person now owns the text). Pin and unpin are the user's; an agent's pin
is only ever a request the user approves (§5.2 step 3a).

A user edit of a pending agent proposal transfers ownership before issuing its replacement
approval (R456). The entry stays pending and retains the run's taint and provenance. Approval
activates the reviewed version with the user as its owner. Later agent writes cannot overwrite
it and agent deletion always needs approval. An edited pending import remains an import and
requires `memory.reviewImported` (§5.11).

### 5.4 Normalisation and dedupe

`content_hash = sha256(kind + '\n' + fold(title) + '\n' + fold(content))`, where `fold` is NFC,
trim, collapse whitespace, lower-case. Exact duplicates are blocked by `ux_mem_hash`; the user path
returns `memory.duplicate` with the existing id so the UI can scroll to it.

### 5.5 What enters the context

Order and placement are L07's; the content is defined here. Nothing is loaded when the agent's
`memoryEnabled` is false, and nothing — neither pinned entries nor recall, of the agent or the
workspace — is loaded for a run whose `instruction_source` is `external` (L09 §5.6.1, core3#4)
unless the user opted the agent in (L10 `external_memory`, local-only, with the statement
`agents.external_memory_risk`): `off` (default) → the memory provider returns empty sections, so
"It never sees your memory" holds even when the agent replies in place to the stranger who wrote to
it; `pinned` → only the agent's pinned entries (never the workspace's); `pinned-and-recall` →
pinned entries and recall over the agent's own untainted entries (workspace entries never). L07
§5.1 places the sections; this rule makes the provider itself decide, so an L07 change cannot widen
it.

1. **Pinned:** all `active` pinned entries of the agent, then of the workspace, as
   `- [kind] title: content`, within the §5.1 budget.
2. **Recall:** at the start of each run, the query is the triggering user message (or the routine
   instruction), truncated to 512 tokens. Hybrid retrieval (§5.6) over active, unpinned entries of
   the agent and the workspace returns up to 5 entries that pass the admission rule of §5.6 within
   1 000 tokens. Recalled entries are placed in a delimited block marked "memory: notes saved
   earlier, may be outdated". Placement is L07's: pinned entries in section 10, recall in section
   13 as part of the turn context, which L07 freezes at the run's first model call and replays
   verbatim in later turns (core#29); entries that do not fit are reported as `dropped`.
3. **Tool:** `memory_search` gives the agent explicit access beyond the recall.

An `active` entry with `tainted = 1` and `reviewed_at` null (an entry stored before this rule, or
one an auto-allow rule let through) enters pinned context, recall and `memory_search` results
wrapped as untrusted content, and taints the session it enters (L09 §5.15 lists it as a source);
the Memory page shows it with "Mark reviewed", which sets `reviewed_at` (core4#13).

Every admitted retrieval counts, including a repeat within one run. The run-end transaction
increments `use_count` by the number of uses per entry and updates `last_used_at` once.

### 5.6 Hybrid retrieval

1. Query terms: tokenise with the FTS tokenizer, drop tokens shorter than 3 characters and the
   bundled English and Portuguese stop words (`src/core/memory/stopwords.ts`). No terms left →
   the FTS list is empty.
2. FTS5: `memories_fts MATCH <remaining terms OR-joined, quoted>` ranked by `bm25()`, top 50,
   filtered by scope, agent and `status = 'active'`.
3. Vector: embed the query in the active space (query prefix per model, e.g. `query: ` for e5),
   KNN top 50 in `vec_memory_<ems>` with `agent_key IN (agentId, 'ws')`; hits with cosine below
   the space's `recall_floor` (0.35 for e5-small) are dropped.
4. Reciprocal rank fusion: `score = Σ 1 / (60 + rank)` over both lists.
5. Admission (recall and auto-injection; `memory_search` and `knowledge_search` return the fused
   top `limit` without it): an entry is admitted when it is in both lists, or only in the vector
   list with cosine ≥ the space's `vector_only_floor` (0.5 for e5-small). The vector-only path is
   what lets a Portuguese query recall an English note, which FTS never matches (work#31).
6. Order: fused score desc, then `updated_at` desc.

With no active space (`text-only` mode), only steps 1–2 run, admission is "in the FTS list" and
the top 5 are taken. The query embedding is cached per run.

### 5.7 Consolidation

A daily job at 03:40 local time (or at next boot when missed by > 24 h; a clock that was set back a
little brings no second pass, R5407), and `consolidateNow`, per
agent that has ≥ 50 active unpinned agent-authored entries changed since its last consolidation:

1. Candidates: active, unpinned, `source = 'agent'`, `tainted = 0` entries of that agent. User,
   pinned, tainted and workspace entries are never changed by consolidation.
2. Cluster by cosine ≥ 0.85 (greedy, max cluster size 8). Without an active space, cluster only by
   identical normalised titles.
3. For each cluster of ≥ 2, call the model `resolveRole('fast', { forModelId: <the agent's model> })`
   returns (L04 §5.8 "Boundary for one-shot calls": the `fast` model the user set explicitly, else
   only a model reachable from the agent's own model, else the agent's model when it qualifies for
   one-shot) with a fixed prompt asking for one merged `{title, content, kind}` or `keep-all`. So
   an agent's memory goes to no provider the agent's model chain does not reach unless the user
   chose that provider for `fast` (§5.9). The call is recorded in the
   ledger with `purpose = 'memory-consolidation'` (L21) and counts toward the workspace budget.
4. Apply: the newest entry becomes the survivor (revision saved), the others are deleted with
   revisions kept 30 days so `restoreRevision` on the survivor can bring text back.
5. Entries with `use_count = 0`, older than 180 days, are listed to the user as "stale" in the
   Memory section. Return the computed optional `stale` flag on entries in both `memory.list`
   and `memory.get`. A maintenance pass never deletes an active entry solely because of age.

Consolidation is skipped when L04's `resolveRole('fast', { forModelId })` returns `null` (no model callable
one-shot, e.g. a user whose CLI subscriptions lack verified support; L04 §5.8, work#26), the agent's memory is
disabled, or the workspace setting `memory.consolidation` is off (default on, L26). The skip is
shown in the Memory section ("Consolidation needs a model Koda can call directly"). Max 20 model
calls per agent per run of the job.

**Retrying a partially completed window (R3383).** Check the agent's current
model, memory settings, eligibility, authorization and budget before sending
each group. Discard a pending response when the role, login, consent or source
notes change. A failed call, timeout or invalid response leaves that group
pending. A successful merge or `keep-all` completes that group's work.

The next window may retry up to 20 pending groups of up to eight original
entries each, even when another merge reduced the eligible count below 50.
Recheck eligibility, membership and revisions before retrying. Drop a group
if an entry was edited, deleted or pinned. Preserve the original window's
timestamp so newer entries still count toward the next 50-entry threshold.
The pending marker contains only grouped sequence numbers, timestamps and
revision numbers. No prompt, memory text or credential is stored in it.

**Host runs and mirrored sessions** (remote-Core hosts, L24b §5.16, §5.19). A run on a host reads
and writes this agent's memory through `home.memory.search` and `home.memory.write`; L11 handles
those calls exactly as for a local run of the same agent: the §5.2 rules and approvals apply, the
provenance points at the desktop's mirror session and message, and `tainted` comes from the host
run (a host run is tainted whenever the same run would be locally; L24b mirrors its taint). For
consolidation and forgetting, entries from mirrored sessions are entries of that agent like any
other: untainted ones are §5.7 candidates and tainted ones stay excluded.

### 5.8 Forget and clear

`memory.delete` hard-deletes rows, FTS rows, vectors and revisions in one transaction.
`memory.clear` (Danger zone "Reset memory") does the same for every agent-scope entry of the agent,
including pending entries. Workspace entries are untouched. Closing a pending proposal appends
the terminal `message.block_updated` event (§4.1, R458). Existing saved cards stay in the
transcript and resolve their `memoryId` to render as "forgotten". Agent deletion
cascades through `memory.clear` without the name check (L10 §5.4).
The Privacy checklist asks for every selected name, including archived agents. List all agents
because counts omit rejected entries and cannot prove that an agent has nothing to clear (R371).

### 5.9 Embedding model and versioning

When approving a paused estimate, send the building space id in `expectedSpaceId` (R376).
Check it in the same write as the resume. If the space changed or no matching job is
paused, return `embedding.nothing_paused` and refresh the estimate without resubmitting.
Older clients may omit this optional field.

Default: the **local** model `intfloat/multilingual-e5-small`, int8 ONNX (118,308,185 model bytes, 135,392,183 bytes with the tokenizer and configuration, 384 dimensions),
run with `@huggingface/transformers` in the embedder worker (L02/L27). Reason: it works offline,
costs nothing, covers English and Portuguese, and does not send memory or knowledge to a provider
the agent may not use.

**Download consent (work#33).** The model is not bundled. It is downloaded from Hugging Face
(`huggingface.co`), from the repository, revision and file list pinned in the app's model manifest
(`src/core/memory/models.ts`), each file's sha256 pinned there too; a file whose hash differs is
deleted and the download fails. Nothing is downloaded until the user accepts once, in onboarding or
in Settings → Memory, where the dialog names the host and the size
(`memory.acceptModelDownload`, which sets setting `memory.embeddingDownloadAccepted`). Until then,
and after "Not now", retrieval runs in `text-only`
mode. Files go to the data dir's `cache/models/` (L02 §5.1) with progress shown in Settings.
Read the total for the complete revision from the manifest-backed status, including the tokenizer
and configuration. Settings distinguishes transfer and integrity failures. A manual retry shows
the current host and size again. The onboarding row shares this confirmation with Settings but
never starts OCR. The separate text recognition download names its own host and size (R369).

The user may instead pick a provider embedding model (`setEmbeddingModel`) from a connected
provider whose profile lists embedding models (L04); those calls are recorded with
`purpose = 'embedding'` and the Settings choice names the provider. `kind: 'none'` selects
text-only mode. A provider revision identifies the API slug, first-use UTC date, dimensions and
prefixes. Reuse the stored date across restarts. A change to the vector width or either input
prefix invalidates a pending request against the old space.

Before switching to a provider, show its name, selected model and which content
will be sent for indexing and search. An estimate requiring approval is a second decision.
Unpriced work is labelled as unknown. Recheck the exact provider and model selected in the common model picker and any paused build's identity
and estimate before sending a confirmation (R369).

Model files are installed as a set under a revision-specific cache directory. The downloader
uses only manifest URLs through the guarded transport and enforces exact lengths and SHA-256
before publication. An incomplete set cannot replace another revision. Runtime loading is
offline and verifies the cache again (R271). Startup checks the cache without fetching any
files, even after a previous acceptance. If the current assets are missing, Settings can
start a new transfer. A replacement local extractor cannot search a previous revision.
Edits during a vector extension outage invalidate the affected row ids before hybrid search
resumes.

**Timing of a replacement (R545).** On the single writer, price a new provider
space before opening its change transaction. A reader thread brings the passages and the Core
counts them for at most 4 ms at a time (R5497). The spaces are read again after the quote, and
the decision and its transaction follow without yielding. A choice that is made while the quote
is counted replaces it: the older one ends with `rpc.cancelled`. Leave the current build untouched
if confirmation is needed. Repeat the quote for a new selection. Switching back
to the existing active space must still retire a different unfinished build.

**Cost guard for provider spaces (work#34).** Before building a provider space, the Core estimates
the tokens to embed from complete provider passages for knowledge and active memories, including
document prefixes and headings (R534, L13 §5.2.1). Use the same estimator when admitting each
uncached batch and the price rule from L04 (unknown when unpriced). Above 1 000 000 tokens,
`setEmbeddingModel` without `confirmEstimate: true` fails `embedding.confirm_required` with the
estimate and nothing changes. A rebuild that the Core starts by itself on a provider space
(revision change) above the same threshold starts `paused` with reason `confirm` and raises an
inbox notice (L25 kind `notice`); `memory.resumeEmbedding` continues it. During any provider
backfill each batch first checks the workspace-month budget (L09 §5.13); a batch that would exceed
it pauses the build with reason `budget` until the user raises the limit and resumes. Queries keep
using the old space while paused.

For L13 ingestion, check a separate quote against the active space, its revision and the
ordered uncached inputs before the first provider batch. After a budget stop, only a
matching approved remainder may continue without another large-work prompt (R478).

Until the first space is `active` (download not accepted, pending, failed, or a paused provider
build), retrieval runs in `text-only` mode and `memory.embeddingStatus.mode` says so.

**Re-embed:** changing the model, or a model revision change detected at boot (local file hash,
or a provider profile marking a new revision), creates a `building` space with fresh vec tables and
backfills memory and knowledge vectors in the worker in batches of 64 texts, newest first. Queries
keep using the old `active` space until backfill completes, then the switch is one transaction;
the old space is `retired` and its tables are dropped 24 h later. If a provider space's provider is
disconnected, the system switches to the local default and starts a rebuild; text-only mode
applies meanwhile. Vectors are never compared across spaces.

A locked vault can temporarily hide a configured API key (R543). Retain the chosen
embedding space and any build across this state. While that provider is locked,
search uses text only. No provider inference, background indexing or fallback
selection starts for that space. Keep ingestion and sync jobs queued if the active
space requires the locked key. Keep both the item estimate and a pending build
decision intact if the owner tries to confirm before unlock. Return
`vault.locked` so the owner can retry. Revalidate the provider and model at
unlock before resuming. Honor any explicit choice of text-only mode and the normal
disconnection rules. A local provider does not depend on an API key.

After inference, recheck the batch within the writer transaction. Read eligible missing
rows once per corpus using one JSON array of sequence numbers. Compare the owner, hash,
text and heading to the input snapshot. Keep the original order and reuse prepared
statements for vector and cache writes. A quota failure rolls back the entire batch.
A stale row remains eligible for a later pass if it still needs a vector (R400).

For each consecutive group of knowledge vectors with the same owner, check quota against
the sum of the actual vector bytes before inserting any of them. Apply one usage delta
for the group in the same transaction. A change of agent or a memory row ends the group.
Existing reservations still reduce the available space. Cache reuse follows the same
rule as backfill (R401).

### 5.10 Memory snapshot for automations installed on a host (R62)

An automation installed on a host (L18 §5.13.2) carries a snapshot of its agent's memory so its
runs can search memory while this computer is off:

- **Contents:** the agent's `active` agent-scope entries that are untainted or reviewed (pinned ones
  are in the bundle anyway), as text (R5129). Workspace entries are not copied: they belong to every
  agent and stay on this computer. When the words of its runs come from outside, only untainted
  entries are, and only with `external_memory: pinned-and-recall`. A delegate of the automation has
  no snapshot.
- **Size:** at most 2,000 entries and 1 MiB of text, newest first; the editor lists the count and
  size.
- **Freshness:** a change of an entry makes the content of the install new, and it is sent at once
  while linked, else at the next link (L24b §5.33.4).
- **Writes** on the host are deferred home writes (§3.3 "Host runs"); the snapshot is read-only.
- **Forget:** deleting or clearing memory (§5.8) is such a change, so the host drops the forgotten
  entries at its next link; the editor says the host may hold them until then.

The snapshot crosses the link as validated records. The reader builds a read-only text index of it.

### 5.11 Imported entries (work4#18, core4#13)

Memory brought by an agent import (L10 §5.9, folder, zip or archive) is untrusted input:

- every entry is stored with `source = 'import'`, `tainted = 1`, `pinned = 0`, the agent's id,
  and no run provenance; `kind` must be valid for the scope (agent scope only; workspace entries
  in a package are dropped and counted in the review's warnings); limits of §5.1 apply, and
  entries over them are dropped and counted;
- entries accepted in the import review (L10 `acceptMemory`, which listed each text in full) are
  `active` with `reviewed_at` = the commit time; the others are `pending` in the Memory page's
  review queue, outside pinned context and recall, until `memory.reviewImported`;
- a pin the file asked for is never applied from the file: the review shows it with R67's
  statement and applies it only to an accepted entry the user switched on (L10 `pinMemory`), and
  the review queue offers the same switch;
- consolidation (§5.7) never merges an imported entry until it is reviewed.

## 6. Failure and recovery

| Failure                                                   | Behaviour                                                                                                                          | User sees                              |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| Embedding fails for one write                             | row saved, vector missing; a retry queue re-embeds every 10 min (max 6 tries)                                                      | nothing; FTS still finds it            |
| Model download not accepted                               | nothing downloaded; `text-only` mode                                                                                               | Settings offers the download           |
| Model download fails or a file's sha256 differs           | file deleted; retried with backoff 1 min → 1 h; `text-only` mode                                                                   | Settings shows the error and "Retry"   |
| Host link down during a host run (R29)                    | writes deferred and replayed at the next link; search and recall use the snapshot if any, else `host.home_unreachable` (retryable) | the tool error in the run's work block |
| Provider build paused (`confirm` or `budget`)             | old space keeps serving; nothing embedded                                                                                          | inbox notice and Settings "Resume"     |
| Approval never answered                                   | expires per L09 → `rejected`                                                                                                       | inbox item closes as expired           |
| Consolidation model call fails                            | cluster skipped; job continues; logged                                                                                             | nothing                                |
| Crash mid-backfill                                        | `building` space resumes from the last batch checkpoint at boot                                                                    | progress continues                     |
| FTS/vector out of sync (detected by integrity job weekly) | rebuild FTS from `memories`; re-embed missing vectors                                                                              | nothing                                |

The weekly integrity job stores the last successful completion time under
`embedding.maintenanceAt` in `kernel_meta` (R522). At boot, schedule the remaining time to
seven days. If a check is overdue or the timestamp is missing or in the future, run it
15 minutes after the start, because it holds the Core for as long as it reads: about half a
second for 50,000 passages (R5514). In one transaction, remove cached vectors unused for more than
30 days, verify both external-content FTS indexes, rebuild any inconsistent index and
record completion. A failure rolls back the timestamp and retries in ten minutes.
This repair also runs in text-only mode. Only an available vector backend resumes the
normal embedding queue, with its existing consent and budget rules.

## 7. Security

- **Persistent prompt injection (finding 15):** agent writes after untrusted content need approval
  and keep `tainted` and provenance; workspace writes by agents always ask; an agent's pin is a
  request that always asks (R67); recall
  is wrapped in a delimited, labelled block (L07) and treated as data. Imported entries are
  tainted, unpinned and out of context until a person accepts their text, and an unreviewed
  tainted entry taints the session it enters (§5.5, §5.11).
- Memory is plaintext in `koda.db` (declared in L03). The Memory section shows a hint not to save
  secrets; the L03 secret redactor runs over `remember` input and rejects content matching a
  stored secret value with `memory.contains_secret`.
- Workspace facts are visible to every agent; `memory_search` never returns another agent's
  agent-scope entries.
- Consolidation never touches tainted or user entries, so a poisoned note cannot be laundered into
  a clean one.
- Provider embeddings send text to that provider; the Settings choice names the provider and
  large builds need confirmation of the estimated tokens and cost (§5.9).
- The local model is downloaded only after consent, from a named host, with pinned hashes (§5.9).
- Writes after knowledge or attachment content entered the context ask even though that content
  does not taint (§5.2, work#15).
- A restored backup recalls the same entries for the same agents because FTS and vector rows are
  keyed by `seq`, an explicit integer primary key that `VACUUM INTO` preserves (work#14).

## 8. Performance

Measure the built worker with pinned assets. Report model-only throughput separately from
end-to-end corpus backfill. For the shared worker, record RSS changes for the entire process
before and after model load as a proxy. A process delta includes native code and allocator
effects and cannot establish a hard per-thread RSS bound. See the [measurement protocol](../../testing/verify-log.md#local-inference).

| Operation                  | Budget (p95)                           | Technique                                                                                                 |
| -------------------------- | -------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Recall at run start        | 40 ms with a warm model                | FTS + KNN on a read-only worker connection; query embedding in the embedder worker (≈ 10 ms for e5-small) |
| `memory.list` page         | 20 ms                                  | index `ix_mem_agent`                                                                                      |
| `remember`                 | 30 ms + embedding (async)              | insert synchronous, vector written by the worker after commit                                             |
| Backfill                   | ≥ 200 texts/s local on a 4-core laptop | batches of 64, yields between batches                                                                     |
| KNN on 2 500 vectors × 384 | < 5 ms                                 | `vec0` partitioned by `agent_key`                                                                         |

To measure the provider quote without a provider account, set
`KODA_MEMORY_BENCH=provider` on the workload command below. It prices 2,000
passages with distinct titles, reports the first of ten quotes and the warm p95,
and checks that token counting takes place outside the writer transaction.
This measures the quotation alone. L27 B14 still needs concurrent streaming,
report reads and ingestion.

Run `pnpm exec vitest run --project node src/core/memory/workload.test.ts --reporter verbose`
for the SQLite workload. Its annotation reports the first sample and the warm p95 separately.
The fixture measures text-only writes near the agent limit and reads with 2,000 agent notes,
500 workspace notes and 384-dimensional synthetic vectors. The fused time excludes inference
and worker transport. For the offline extension (R493), run `pnpm build`, set `KODA_MEMORY_BENCH=local` and
`KODA_INFERENCE_CACHE` to a verified asset directory and run the same test with the
repository's local `CI=1` Vitest limits. The ordinary fixture remains model-free.
With explicit consent in a temporary database, measure startup through activation
of 2,500 persisted local vectors, then 51 distinct run-start queries. Report first
and warm p95 separately. Check every query reaches the hybrid worker. Include the
loaded process RSS and its change from before startup, and distinguish worker
ranking time from the full recall path. Use timing as evidence, never as a CI gate.

For the offline RSS control (R506), use the same build and verified cache. Run
`node --experimental-strip-types test/smoke/worker-rss.ts` in three fresh Node 24
processes. The probe runs the built worker without Vitest, the Core services or a
database. Measure process RSS before launch, at the first protocol rejection (ready
without E5), after the first real query, after eight more queries, after 640 and 2,500
short passages, and after termination. Use 39 batches of 64 and one of four with
production slices of eight for this input width. Compare paired deltas with the L27
250 MB allowance. Worker V8 counters describe allocations, not thread RSS. The
first query includes asset verification, model loading and one inference.
On the R493 build, median RSS growth from ready to first query alone reached
662.34 MB on macOS and 476.10 MB on Linux with four CPUs (three runs each),
above the proxy budget on both platforms.

With 2,500 persisted local vectors (R493, R505), the median warm recall p95
was 7.74 ms on ARM64 Darwin and 9.80 ms on the four-CPU Linux guest. The first
recall with a cold ranking reader took 103.82 and 77.07 ms. Process RSS grew by
704.95 and 638.57 MB. See the [workload and remaining memory check](../../testing/verify-log.md#m4-memory-and-knowledge-measurements-2026-12-16).

## 9. UI mapping

The editor shows workspace, active and pending items separately. The reset count includes pending entries and excludes shared entries. Restoring a revision refreshes the list and closes the editor (R361).

The chat card resolves a live memory id before offering Undo. A pending proposal links to the
approval inbox. A rejected, missing or tainted memory provides no destructive shortcut. Confirm
the current text before forgetting an entry. For updates, show the previous version and use
`memory.restoreRevision`. Refresh the revision history before enabling Redo. A concurrent edit
closes the prior confirmation. Save again is available in that mounted card only after the
person removed an active entry there. It creates a new user entry and leaves the historical
id forgotten on reload. The text used for this action never enters the persisted UI state.

The web simulator binds a pending card to the exact revision in the inbox. Editing that revision
retires the previous decision and updates the transcript with the new approval id. Rejecting,
expiring or removing the pending entry closes the card. Approval refreshes the card with the
active entry. Clearing the agent's memory or deleting the agent cancels open proposals.

| Screen / type                            | Fed by                                                                                  | UI change required                                                                                                                                                                                                                |
| ---------------------------------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Memory section list, search, kind filter | `memory.list`, `memory.counts`                                                          | paged list instead of `agent.memory`; `filterMemory` stays for the visible page; a "Shared" badge and group for `scope: 'workspace'`; "Pending approval" group with Approve/Reject (answers the approval)                         |
| Pending memory decisions                 | `approvals.answer` for agent proposals, `memory.reviewImported` for imports             | Match the proposal by `provenance.approvalId` even after reconnect. Accept once or deny. Never review a proposal as an import. A missing reference or failed decision leaves the row visible with a retry or refresh path (R484). |
| Add/edit dialog, pin, delete             | `memory.create/update/delete`                                                           | scope choice ("Only {agent}" / "Every agent") limited to fact/preference for workspace                                                                                                                                            |
| Master toggle                            | `agents.update { memoryEnabled }`                                                       | —                                                                                                                                                                                                                                 |
| Entry detail                             | `memory.get` provenance                                                                 | "Saved from <conversation>" link; revision list with Restore                                                                                                                                                                      |
| Danger zone Reset memory                 | `memory.clear`                                                                          | count comes from `memory.counts`                                                                                                                                                                                                  |
| Chat `memory` block                      | L06 block with `memoryId`, `status`                                                     | shows saved / updated / pending / forgotten                                                                                                                                                                                       |
| `ContextUsage.memory`                    | L07 from §5.5                                                                           | —                                                                                                                                                                                                                                 |
| Settings → Memory                        | `memory.embeddingStatus`, `setEmbeddingModel`, `acceptModelDownload`, `resumeEmbedding` | new rows: embedding model, download consent naming the host and size, download progress, cost estimate confirmation for provider models, paused-build banner, consolidation switch (L26)                                          |

`lib/memory.ts` (`filterMemory`, `countByKind`) stays for client-side refinement of loaded pages.

## 10. Acceptance criteria

All criteria run in the `node` Vitest project on `linux-ci` with the fake clock and fake embedder
unless tagged otherwise (core#42).

1. In effective `auto-edit`, an untainted run's `remember` to agent scope creates an `active` entry with run, session,
   conversation and message provenance and appends a `memory` block with `status: 'saved'`.
2. After the fake provider returns web content (run tainted), `remember` creates a `pending` entry
   and an approval; approving makes it `active`, rejecting makes it `rejected`, and the same proposal
   later returns `duplicate`.
3. Any agent `remember` with `scope: 'workspace'` asks for approval, tainted or not.
4. An agent never pins by itself: `remember { pin: true }` from an untainted run in `full-access`
   with an allow rule for `remember` still raises a `memory.write` approval with `pin = true` and
   creates a `pending`, unpinned entry; approving it makes the entry `active` and pinned; denying it
   leaves it `rejected`; `remember { pin: true }` matching an existing unpinned entry asks to pin
   that entry (R67).
5. Exact duplicate user creates return `memory.duplicate` with the existing id.
6. A near-duplicate (fake embedder cosine 0.95) agent write updates the existing agent entry and
   stores a revision; against a user entry, or against an agent entry the user approved as pinned,
   it creates a new unpinned entry and leaves the matched entry's text and `pinned = 1` unchanged
   (work5#11).
7. Pinned entries appear in every context of the agent within 2 000 tokens; with memory disabled,
   neither pinned nor recalled entries appear and the memory tools are not offered.
8. Recall returns the admitted, RRF-fused top 5 for a fixture corpus and matches a reference
   implementation; a query sharing only a 2-letter token or a stop word with an entry does not
   recall it; a vector-only hit with cosine 0.45 is not recalled and one with 0.55 is (fake
   embedder, e5 floors).
9. With no embedding space, retrieval is FTS-only and `embeddingStatus.mode` is `text-only`.
10. `memory_search` from agent A never returns agent B's agent-scope entries.
11. Consolidation merges two agent-authored untainted clusters with the fake `fast` model, records
    the ledger row with `purpose = 'memory-consolidation'`, and leaves user, pinned and tainted
    entries unchanged; `restoreRevision` brings back merged text.
12. `memory.delete` leaves no row in `memories`, `memories_fts`, the vec table or revisions.
13. `memory.clear` deletes all agent-scope entries of one agent and none of another agent's or the
    workspace's.
14. Changing the embedding model builds a new space while queries keep using the old one, switches
    atomically, and drops the old tables after 24 h (fake clock).
15. Entry, pin and per-run write limits return the listed error codes at the boundary values.
16. `remember` content equal to a stored secret value is refused with `memory.contains_secret`.
17. A run whose context received an auto-injected knowledge snippet from an uploaded file is not
    tainted, yet its `remember` to agent scope creates a `pending` entry and a `memory.write`
    approval.
18. A proposal rejected 3 days earlier returns `duplicate` without a new approval; after the
    7-day purge the same proposal asks again.
19. In an unattended (schedule) run, `forget_memory` on the agent's own untainted entry creates a
    `memory.delete` approval instead of deleting.
20. After `VACUUM INTO` a backup, restoring it (L02) and querying, recall for agent A returns the
    same entry ids as before and never an entry of agent B; FTS and vector rows join on `seq`.
21. No network request for the local model is made before `memory.acceptModelDownload`; a
    downloaded file whose sha256 differs from the manifest is deleted and the mode stays
    `text-only`.
22. `setEmbeddingModel` to a provider model with 1.5M estimated tokens and no `confirmEstimate`
    returns `embedding.confirm_required` and creates no space; with it, the build starts and pauses
    with reason `budget` when the next batch would exceed the workspace-month budget.
23. On a host run without a snapshot and the link down (fake link), `memory_search` returns `host.home_unreachable`
    with `retryable: true` and the run continues to completion.
24. A `home.memory.write` from a tainted fake host run creates a `pending`, `tainted = 1` entry with
    provenance on the mirror session and is not a consolidation candidate; the same write from an
    untainted host run is `active` and is a candidate like a local entry.
25. For an `anyone` agent with a pinned workspace memory and a pinned agent memory, and an agent
    memory that recall would match, a run with `instruction_source = 'external'` gets empty pinned
    and recall sections from the memory provider, and none of the three strings appears in the
    assembled request (fake provider capture); the same agent's owner run contains all three
    (core3#4).
26. With `external_memory = 'pinned'` the same external run gets the agent's pinned entry only (not
    the workspace's, no recall); with `pinned-and-recall` it also gets the recalled agent entry;
    raising the setting from a device returns `rpc.forbidden` (L10).
27. An external run's `remember` creates a `pending`, `tainted = 1` entry and a `memory.write`
    approval with flag `external`, even in `full-access` mode with an "Always allow" rule.
28. Deferred write (R70 4): a host run with the link down calls `remember`; it returns
    `status: 'deferred'`, nothing is stored; at reconnect the replay stores one entry (two replays
    of the same `callId` store one) with provenance on the mirror session.
29. Snapshot: an installed automation's host run with the link down finds an agent entry through
    `memory_search` from the snapshot; a workspace entry and a tainted unreviewed entry are not in
    it; forgetting the agent entry bumps the automation's `rev`.
30. Deferred write provenance (R77): a tainted autonomous host run's deferred `remember`, replayed
    while the desktop-known taint of its mirror is clean, becomes a `memory.write` approval that
    shows the recorded taint sources; nothing is stored `active` before the answer.
31. Imports (work4#18): an imported entry is stored `source = 'import'`, `tainted = 1`,
    `pinned = 0`; while `pending` it is neither recalled nor in pinned context; after
    `memory.reviewImported { accept }` it is recalled, has `reviewed_at`, and its run stays clean;
    `memory.reviewImported` from a device is refused.
32. A legacy `active` entry with `tainted = 1` and `reviewed_at` null that is recalled taints the run
    and appears inside untrusted-data delimiters; after "Mark reviewed" it does neither.
33. Pin at the limit (§5.2 step 3a): with 20 pinned agent entries, approving a `remember { pin: true }`
    returns `memory.pin_limit` in the approval answer, and the entry is `active` with `pinned = 0`;
    the `memory` block says it was not pinned.
34. Near-duplicate after an ask (§5.2 step 4): a tainted run's `remember` whose text is a
    near-duplicate (fake cosine 0.95) of an untainted agent entry creates a `pending` entry; once
    approved it is a separate `active`, `tainted = 1` entry, and the matched entry's text,
    `tainted = 0` and revisions are unchanged.
35. `setEmbeddingModel { kind: 'none' }` with an `active` space retires it (tables dropped after
    24 h, fake clock) and `embeddingStatus.mode` becomes `text-only`; with a `building` space it
    drops that space and leaves no `active` one.
36. Consolidation boundary (§5.7 step 3, L04 §5.8): for an agent on a local Ollama model with a
    cloud `chat` default and `fast` unset, consolidation calls the Ollama model and never the cloud
    fake; with `fast` set explicitly to the cloud model it calls the cloud model.

## 11. Open contract additions

Everything below is in the code since the freeze of M11 (checked name by name on 31 December 2026). The
list stays as the record of where each part came from. What could not be verified against a vendor or a
real machine is in `docs/testing/verify-log.md`. A new request goes here until its owner has taken it.

Satisfied and removed: L24b (deferred memory writes in `deferred_home_calls`, the memory snapshot
in the install template, `home.*` inputs `{ rootRunId, runId, callId }`; L24b §5.19, §5.33.4), L08
(`remember { pin? }`; `status: 'deferred'` results and the "Host runs" table, L08 §5.10), L09 (a
pin request and every memory write of an external-instruction run always ask, L09 §5.2 step 16;
memory per `external_memory`, L09 §5.6.1), L07 (assembly per `external_memory`, L07 §5.1).

Round 6 requests answered by their owners: L09 §5.15 lists memory entries with `tainted = 1` and
`reviewed_at` null as a taint source (§5.5); Add agents (`storage.importAgents`, L02 §5.10) imports
memory through §5.11, and Replace keeps the archive's memory as it is.

### Contracts (coordinator, at the owning milestone)

- Views (R18): `MemoryEntry` gains `scope`, `status`, `tainted`, `provenance`, `reviewedAt`,
  `source` adds `import`; RPC `memory.reviewImported` (§3.2), and "Mark reviewed" as
  `memory.update { reviewed: true }`;
  `EmbeddingSpaceInfo` gains `download` and `paused`.
