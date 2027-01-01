# 0077. Separate internal MCP capacity from RPC admission

## Context

An index refresh may legitimately exceed 60 calls in one minute. External RPC
clients must receive backpressure immediately. Using the system principal to
route an internal read through the API would exempt the read from throttling.

## Decision

Keep the clock-based token calculation in the kernel. Allocate a separate
budget to each caller domain. The API returns the wait length to the client.
MCP waits before acquiring a process lease or a server concurrency slot. Alias
access to the same account uses one key.

## Consequences

Internal reads cannot consume desktop quota. Cancellation before wake-up keeps
the next token available. Both limits reset on restart and need no durable state.
The knowledge connector may pace individual reads more conservatively.

## Alternatives considered

A global bucket would couple unrelated providers. Duplicating the calculation
would invite different rounding and clock behavior. Rejecting excess internal
work would interrupt long indexes.
