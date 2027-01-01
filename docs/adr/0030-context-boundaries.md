# ADR 0030 — Ownership of context data and files

## Context

A single agent can send an attachment, cite knowledge, export an artifact and add a memory
during one run. A crash between file I/O and a new owner could lose a reference, double count
storage or publish an event before the data it describes is visible.

## Decision

Keep SQLite writes synchronous and pass the existing write transaction into the owning
module. Stage bytes and reserve space before the write. Transfer the reference and account
for the actual bytes inside the owner transaction. Release the reservation on success or failure.
A committed deletion removes the owner, leaving physical collection to the blob store.
After-commit handlers wake workers and publish transient changes.

The upload module validates pending ownership. Storage owns quota reservations and recounts.
Memory owns embeddings and ranking for memory and knowledge. Knowledge owns source admission
and citations. Skills owns versioned files and their materialization. Artifacts owns output
registration and snapshots. Engine owns history import. Context owns compaction boundaries.

The transport adapter delegates to interfaces derived from each parsed contract procedure.
Use type-only imports from contracts and other modules' ports, with concrete dependencies
injected at composition. An internal history import is never a remotely callable operation.

## Consequences

Owners can roll back a multi-record write together. Expiry and reconciliation must reclaim
abandoned staging data. Recovery must bind all modules before dispatching background jobs.
The real composition and restart tests must cover both sides of the transaction.

## Alternatives considered

One context service would mix retrieval, quota checks and filesystem privileges. Independent
commits per module would require recovery for every gap between owners. Both approaches
make authorization and rollback harder to test.
