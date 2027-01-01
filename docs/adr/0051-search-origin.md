# ADR 0051 — Authorize search replay by local step

## Context

ADR 0040 limits native search evidence to the model that received it. A provider
can reuse the same call id on two different turns of one conversation. Matching
that id against any allowed model step would authorize both receipts.

## Decision

Use the local tool step id for the internal search call and result pair. Resolve
that exact step to its preceding model step in the same run and verify the
completed usage, agent and session before allowing the evidence into chat.
Keep the vendor id for transport deduplication. Remove the native call from
outbound history as before.

Paging produces a separate tool result, potentially with its own blob. Recover
its search origin through the recorded page references, including for history
restored from previews. Compare the originating model usage to the requesting
step for live paging and to the current run on each chat assembly. Suppress both
halves of restricted pairs in summaries, which can outlive a model switch.
Relying on an envelope label alone would lose this restriction after re-paging
or preview recovery.

## Consequences

A missing or incomplete origin cannot authorize a receipt. Repeated provider ids
do not hide a legitimate receipt or reveal another model’s result. The existing
step and usage ledger supply the identity without a new persisted identifier.

## Alternatives considered

Choosing the latest match would permit a later call to override an older
receipt. Dropping all collisions would lose valid same-model evidence.
