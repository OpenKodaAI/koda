# 0117. Verify one inventory in a short SQLite read transaction

## Context

Reading each tool in autocommit mode repeatedly establishes SQLite snapshots.
A listing needs a consistent view of permissions, including pending revocations.
Execution must see changes made after the listing.

## Decision

Give the internal covered reader a synchronous batch operation. Take an array of
rows after resolving availability. Verify every input in order inside one SQLite
transaction, preserving individual reset, reporting and revocation behavior.
Leave the separate missing-key check in the registry. Dispatch continues to
make a fresh point read.

## Consequences

The transaction ends before the caller receives the array. A change from another
connection after the snapshot starts is visible at the next read. A read nested
inside a writer sees that writer's pending restrictions. A failed query returns
no partial array. No serialized data, contract or key changes.

## Alternatives considered

Prepared statements reduce compilation cost but leave a transaction per query.
A process cache of signature results could miss a foreign edit. An open-ended
callback scope could accidentally apply an earlier snapshot to a nested call.
