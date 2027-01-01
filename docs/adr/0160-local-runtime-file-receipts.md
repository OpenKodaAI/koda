# 0160. Keep temporary CLI file receipts local

Accepted · L02 §4.4 · L12 §5.6 · L14 §5

## Context

A crash can leave a private copy after its process disappears. A replacement
database could describe files owned by a different workspace.

## Decision

Persist one authenticated receipt per temporary directory. Do not store the
attachment bytes in this table. Recheck ownership and authority before any
cleanup. Exclude these receipts, skill leases and observations from all backup
and export copies. Drop them when sealing a replacement, including older copies.

## Consequences

A crash in the same workspace can be recovered. Restoring a backup cannot
authorize cleanup of the source workspace. The original uploads and skill
library survive replacement.

## Alternatives considered

Scanning paths alone cannot prove identity. Placing cleanup authority beside
the untrusted files would also make the receipt writable by their consumer.
