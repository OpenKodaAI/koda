# ADR 0048 — Scope paid knowledge work to its estimate

## Context

A single knowledge job can process several scans before embedding the result. A queue
flag can authorize an unrelated step. A copied job can also bypass an unresolved charge,
and an exhausted lease leaves no worker to publish the final item state.

## Decision

Record the pending quote and approved fingerprints in kernel metadata per item. Include
the operation, source revision, model and estimate. Match the local reply to the displayed
quote, then recompute the fingerprint before spending. Limit budget continuation to the
approved remainder. Keep retry of a lost response separate from approval of a quote.
Clear approvals on success, removal and detached transfers.

Each pause also owns a fresh, durable public decision identifier (R531). Store it
separately from the work fingerprint, even when the quote is identical. Allocate a
new local identifier for legacy and detached pauses missing one. Consume the identifier
when enqueuing the resumed job. Matching an interruption releases only that attempt.
A budget retry never creates approval for a new operation.

Keep the original sync mode with the pending operation (R532). Forcing a resume can
charge again for a file excluded from an incremental estimate. Always using incremental
mode can skip rereading a file when the owner changed reading options. A surviving job
can recover an older mode. Without evidence of a forced pass, prefer incremental sync.

For unfinished ingests and refreshes, carry redacted part checkpoints and a pending
interruption when paid work may already have started. The last published index and
the unfinished operation coexist on each copy (R533). The owner can search the copy
while deciding whether to retry. Never transfer an approval. Reconcile active
items without live leases or queued work at boot after queue recovery, giving unresolved
media precedence.

The provider adapter supplies a counter for its current document format. The memory module
passes the same heading and text that it will embed. Admission and the last network check
share that projection. Only an explicit budget hold is eligible for continuation.

A reader change persists its scope alongside the job's force flag (R546). A
partial setting cannot authorize repeating an unchanged paid reader. A patch
with no effective change preserves the previous receipt and any pending decision.
A full reread requires an explicit local request. The job keeps its boolean flag
for older records and stores a restricted reader when one applies. A lost job
can recover the same restriction from the item's consent metadata. An invalid
restriction cannot widen the authorization.

## Consequences

A changed quote can prompt again. A prior index remains searchable after exhausted sync.
Recovery uses existing transactional storage and requires no queue schema migration.

## Alternatives considered

Forcing all readers on every edit can repeat an unrelated charge. Rejecting all
remote edits would remove the ability to disable individual readers.

A global resume bit cannot identify which charge the user accepted. Replaying from
scratch on duplication would repeat successful calls. Resetting attempts on boot
could restart a crashing job indefinitely.

Using the stored body size for billing misses the model prefix and heading. Converting every
dispatch error to a budget pause would hide unrelated failures and cancellation.
