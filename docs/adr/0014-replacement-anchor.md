# ADR 0014 — Reserve the guardrail anchor across database replacement

Date: 2026-12-15 · Status: accepted

## Context

An import or a foreign restore creates a new data epoch. A Keychain item shared by both database
files must still recognize the active database until the swap marker is durable. The Core can
continue serving requests until its supervisor restarts it. A concurrent covered write could
otherwise displace the staged reset.

## Decision

Use the covered writer's mutex for an external anchor. Seal the staged database in one SQLite
transaction and take the reset hash directly from that transaction. After closing the connection,
write the reset in the pending slot of the local installation's Keychain item, retaining the slot
that authenticates the current database. A previous commit still pending promotion counts as the
current state when its digest and any reset epoch match the current database.

Write the swap marker only after the bridge acknowledges the anchor. Once the marker exists,
the old writer rejects further covered writes with `data.replaced`. The first verified load of the
sealed state carries the reset through the pre-commit step of signing, so either side of a crash
has a matching anchor. A successful commit consumes the reset.

The failed-start dialog uses the same registry under the data directory lock. The desktop
entry waits for the bridge while the lock is held and before running migrations or advertising
readiness. The previous database is opened read-only for its installation identifier. A second
read of its guardrail state is necessary only when a previous anchor commit is still pending.
An unreadable database takes the backup identifier and never supplies grants.

## Consequences

A failed read or write of the Keychain aborts the replacement and releases the reservation. The
import job records a terminal failure and requires another user confirmation. No bridge request
runs inside a SQLite transaction. Headless hosts and bridges reporting unsupported keep their
transactional metadata anchor. The native Keychain adapter and the separately confirmed
same-machine restore are M11 work.

## Alternatives considered

- Replacing the active slot immediately would make a crash before the swap invalidate the old
  database.
- Writing the reset only to the staged file would leave a Keychain-backed load without evidence
  that the replacement had been authorized.
- Releasing the mutex after the bridge write would let another covered command overwrite the
  pending reset before the restart.
