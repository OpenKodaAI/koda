# 0138. Separate worktree ownership from index serialization

Accepted · [L06 §5.13](../spec/logic/L06-sessions-runs.md) · [L20 §5.6](../spec/logic/L20-code.md)

## Context

A run can own a worktree while taking both of its snapshots. A rewind
compares two trees while a user may still have staged changes. Serializing
only database writes leaves Git and filesystem operations exposed.

## Decision

Reserve a worktree across the asynchronous writer callback. Give Git index
mutations their own queue. Snapshot and restore acquire only the index queue,
so a caller already holding the worktree reservation can use both. Copy the
index into a private operation directory for capture. Load the end tree into
a fresh private index for restore. Restrict restore to literal paths present
in the tree delta and recheck the complete conflict digest before writing.

## Consequences

The real index, branch and stash remain independent of rewind. A refused
confirmation can be retried with the new digest. External editors do not
participate in these queues and may still race a Git process.

## Alternatives considered

A single non-reentrant lock deadlocks nested checkpoint calls. Resetting
the checkout would also affect unrelated paths and the user's staged work.
