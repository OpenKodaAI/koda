# ADR 0052 — Keep the selected embedding space through a locked boot

## Context

A passphrase-protected workspace can start before the owner enters the passphrase.
The connection then reports a derived credential error. Retiring a space in this
state loses the active model and can publish text without checking the pending
embedding estimate. Failing a queued sync on each poll can exhaust all five attempts.

## Decision

Use the vault state and the selected connection's default credential kind to
distinguish temporary unavailability from disconnection. Defer provider work,
keep lexical search available and revalidate after unlock. Leave local providers
independent. Preserve explicit model removal and confirmed disconnections.

Let job owners declare a readiness check by kind. Evaluate these checks outside
the lease transaction. Skip held kinds during selection so the runner can serve
other due work. A normal unlock wakes the runner after revalidation.

## Consequences

A locked workspace retains its index, estimates and remaining attempts through
repeated boots. A pending task may wait indefinitely until unlock or cancellation.
The queue needs no new storage format. Safe mode still runs only requested jobs.

## Alternatives considered

Holding a lease until unlock blocks other jobs on the serial runner. A retry timer
spends attempts and can turn a temporary lock into a permanent failure. Replacing
the configured provider on every locked boot loses the user's selection.
