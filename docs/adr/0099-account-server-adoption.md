# 0099. Adopt a staged MCP server with its account

## Context

The final account ID is known only after the identity probe. A duplicate
connection may replace credentials on an existing account. Persisting a
server before probing would expose a partial result or a second copy of
the credential.

## Decision

Use one short-lived peer for identity and tool discovery. Resolve secrets
through the account owner, verify the active catalogue destination, package
integrity and launch pins before a live lease. Commit the reviewed server
in the same SQLite transaction as the surviving account, tool states and
lock references. Distinguish creation from reconnection explicitly.
Invalidate a prior lease after commit.

## Consequences

Failed probes discard their temporary state. Reconnect retains a server
identifier even when a previous discovery returned no tools. A changed
binding requires renewed review. A live server opens a fresh session.

## Alternatives considered

A separate persisted candidate would require crash cleanup and rollback
across two owners. Carrying the initial session forward would retain
requests and credentials bound to an identity that may no longer exist.
