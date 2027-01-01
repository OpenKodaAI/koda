# 0108. Reuse verified MCP definitions by stored content

## Context

Session listing and lookup read approved MCP tools synchronously. Reconstructing
each schema, recomputing risk and checking the approved digest on every lookup
costs work proportional to the full server catalogue. An unrelated database
write can occur between every two steps of a run.

## Decision

Use one synchronous SQLite read snapshot for server selection, account order
and tool rows. Recheck every server and scope on every call. For user servers,
reuse verified definitions only when all stored inputs, the server name and
transport match. Compare the entire server catalogue even for a single name.
Keep the verified objects private and return independent copies. Always evaluate
integration policy afresh. A missed cache entry follows the existing review
reader, including the server-wide stale-hash failure.

## Consequences

Unrelated writes preserve reuse. A rollback and edits from a second connection
are handled by the same comparison. The first read and a changed server pay
the full verification cost. The cache is local to the inventory instance.
A snapshot is evidence for that read only. Dispatch still verifies eligibility.

## Alternatives considered

Change-feed invalidation would miss direct writes. SQLite connection change
counts alone would miss other writers and can include rolled-back writes.
Caching by approved hash would miss a modified schema with an unchanged hash.
