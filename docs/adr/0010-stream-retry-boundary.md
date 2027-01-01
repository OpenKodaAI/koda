# ADR 0010 — Discard the failed part of a streamed message

Accepted on 2026-12-16. Implements L04 §5.10 and L06 §5.1.

## Context

A single assistant message may contain several completed steps. A stream can fail after
returning a partial answer and before any tool in that attempt can run. Replaying the
message must preserve earlier work while dropping exactly the failed attempt.

## Decision

Use a version-one `message.blocks_discarded` event. Its index is the first block of that
attempt. Both the persisted projection and the live renderer discard the suffix, including
queued deltas. The next attempt can reuse the index starting at offset zero. Its usage is
a separate provider call. Published blocks from previous steps are unchanged.

## Consequences

Replay and recovery must honor the same boundary. Readers need no knowledge of the stream
provider. The event carries only a message ID, an index and a reason. It conveys no raw text,
prompt or provider error.

## Alternatives considered

Replacing the entire message would lose earlier steps. Encoding a reset as an empty block
with a special author would overload the update event and leave trailing blocks visible.
