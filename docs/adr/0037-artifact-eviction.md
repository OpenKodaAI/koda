# ADR 0037 — Preserve artifact eviction across scans

## Context

An agent can keep 5,000 present artifacts. An eviction releases the row and version
references while the output file remains on disk. A rescan that immediately registers
the file again evicts a second file and produces repeated change events.

## Decision

Record one fingerprint per agent and canonical path digest at eviction. Store the
SHA-256 of the file identity, size and modification time as the fingerprint. Compare it
on later scans and discard the marker on change, confirmed removal or explicit tracking.
Only an ordinary verified file read can establish a new artifact.

## Consequences

Unchanged files stay out of the tracked set after restart. The markers contain no
file contents, names or access grants. Removing an agent cascades to its markers.
Identity and metadata can miss a modification that preserves all of them. An explicit
track still works, and no trust or integrity decision uses this fingerprint.

## Alternatives considered

An in-memory set forgets evictions at restart. A single modification-time cutoff per
agent silently ignores files copied with a preserved old timestamp. Keeping a deleted
artifact row would retain history that the cap requires us to release.
