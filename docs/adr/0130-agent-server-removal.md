# 0130. Remove agent servers before completing deletion

## Context

An MCP server can be scoped to a workspace, project or agent. The scope has
no foreign key. Removal also stops the client, revokes authorization and
releases signed tool names, secrets and package pins.

## Decision

Have the agent deletion cascade await the launcher's removal port after marking
the agent as deleting. Reuse the server mutex and the same removal operation
as an explicit deletion. Reject missing and deleting owners when binding or
using an agent server. Recheck the previous and proposed owners inside the
write to prevent a concurrent edit from moving the server out of the cascade.

## Consequences

No database writer is held over shutdown or revocation. A failed cascade keeps
the deleting row for recovery. A retry enumerates remaining servers only and
rechecks each scope under the lock. Unrelated scopes survive.

## Alternatives considered

An event listener can lose cleanup on a crash after the tombstone commits.
A foreign key cannot perform client shutdown or remote revocation.
