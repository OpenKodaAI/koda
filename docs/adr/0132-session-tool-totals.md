# 0132. Count session tools from one verified revision

## Context

A session lists the names already loaded and the token totals still deferred.
A second connection can withdraw a server and load a different tool between
server selection and the session query. For example, a read can report 499
pending tools when the two committed counts are 500 and 299. Availability
callbacks must run outside the signed permission transaction (L03 §5.14).

The first session inquiry also reconstructed every just-approved definition.
Subsequent inquiries copied full schemas and built marked descriptions even
though the response contains only names and totals.

## Decision

Read the session owner, taint, scope, reviewed tools, live policy, signed
permissions, loaded names and threshold in one synchronous SQLite snapshot.
Run native availability callbacks on the captured session context after
closing that read. A new request starts over.

While activating a standalone server, prepare a private copy of the reviewed
definitions and their exact bound values. Complete all database reads before
committing. Only after a successful commit publish it in the existing inventory
([ADR 0108](0108-mcp-inventory.md)). Compare the complete stored rows in a fixed
column order, the server name and transport on every read. A difference runs
the existing approval and hash checks. Keep each inventory local to its Core
and exclude account definitions from reuse.

A count can consume immutable metadata without constructing description
envelopes. The model, search, details and dispatch retain their ordinary
projections. Check current scope, policy, availability, missing rows, signed
permissions, loaded names and threshold every time. Keep the batch checks
in [ADR 0117](0117-signed-inventory.md). A weak map associates the prepared
HMAC key with its vault key buffer. Each read resolves the current key,
computes the HMAC and checks the stored signature and applicable version.

For large lists of ordinary tool names, bind one JSON array to SQLite and
left join the signatures in input order. Each missing name has a null entry
and repeats get their own position. Reject a result of the wrong size.
Use individual queries for small batches, unusual keys, custom filters or
pending restrictions. Preserve per-row reset, revocation and reporting.

## Consequences

Unrelated concurrent writes do not trigger a retry. Opening a new Core,
changing a stored input or switching namespaces may require full validation.
Callers of ordinary lists can still edit their returned objects without
changing any later listing.

## Alternatives considered

A transaction covering the whole call would also surround availability
callbacks. Database change counters would trigger retries for writes in
other sessions. Reusing a previous response or a signature result risks
accepting a withdrawn permission. An approved hash alone cannot detect a changed
schema stored beside the old hash. Moving the first read outside timing would
hide the actual cost of opening a session.
