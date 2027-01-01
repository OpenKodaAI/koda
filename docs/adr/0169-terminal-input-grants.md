# 0169. Tie remote input to a live terminal process

## Context

Restart keeps the terminal id. A delayed desktop decision or a grant keyed
only by tab id could type into the replacement shell. The PTY may also
exit while the final screen is still being saved. [ADR 0139](0139-terminal-channels.md)
puts the live handle in the terminal module. R104 reserves the remote
transport and the `remote_call` producer for M10.

## Decision

Let the terminal module own the in-memory grants and outstanding decisions.
The optional remote port resolves an authorized device, supplies a signal
for the lifetime of that authorization and receives a separate reply
callback for each parked operation. The callback binds the original caller
and operation. A write request carries a byte count, never the data. The
terminal service checks the answer against the contract's confirmation rule
and checks the device and live process again before dispatch.

Only a desktop-approved write can start an eight-hour interval. The first
grant fixes the deadline, including when multiple requests overlap.
Cancel pending input as well as granted input on stop. Invalidate input on
process exit before draining the screen. Expose only active grants through
the terminal view. The change feed signals a metadata change by terminal id.

## Consequences

No approval or grant is a desktop identity. Nothing is recovered after a
Core restart. Production kept the R104 denial until M10, when the remote module
began to supply authentication, scopes, answers and revocation. The signal
of a device also ends with its last connection (R4754). Register
the stop and lookup operations only through that internal binding.

## Alternatives considered

A table would preserve authority beyond the Core lifetime. A transport-only
cache would have to reconstruct PTY ownership and observe exit ahead of the
final metadata transition. A boolean approval on a caller could be replayed
against another operation.
