# 0066. Persist MCP review inputs and private package locks

## Context

An imported HTTP configuration can lack its secret URL. A valid origin alone
cannot distinguish that placeholder from a usable server. A grant also needs its
approved endpoints after restart, and a tool description may keep the same
resource URI while changing other UI metadata.

## Decision

Keep an explicit disabled-only missing URL bit and store an encrypted grant
metadata reference. Bind the metadata to the owner, issuer and resource. Retain
the canonical UI object and token estimate alongside cached MCP descriptors.
Record installation locks with a private blob owner resolved from the server
id and exact lock id. A valid lock owner confers no desktop or device read.

## Consequences

Existing server rows keep their state. An absent endpoint reference cannot
authorize new destinations. A zero estimate requests recomputation. The blob
worker can repair missing and stale lock references after a crash.

## Alternatives considered

Fake secret references would look like valid values. Plaintext token endpoints
would make a writable row a redirect authority. A public attachment owner
would expose package metadata to clients with blob access.
