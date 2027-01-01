# 0156. Bind tool access to a runtime process and its current turn

## Context

An external process can survive a turn or be replaced on resume. Its tools can ask for
permission while Koda tools use the same session, guardrails and approval service.
An answer can arrive after the requesting process has gone away.

## Decision

Bind the local transport to one physical process and authorize each request against the
current turn. Keep CLI permission records separate from calls Koda executes. Share the
decision recorder, redaction and approval state machine. A lost request can cancel only
its pending card. Consume a retry against the original prepared operation and store the
expired approval reference with the new decision.

## Consequences

Restarting a process replaces its transport authority. Native tools keep their existing
execution, consent and recovery rules. Losing the in-memory operation binding can require
a fresh approval. No bridge credential or replayable CLI arguments belong in a tool row.

## Alternatives considered

A listener owned by a conversation would let a replaced process address a new owner.
A separate approval queue would split rate limits, expiry and audit state. Replaying
the saved arguments would give Koda ownership of an operation the CLI performs.
