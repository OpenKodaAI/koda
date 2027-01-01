# 0133. Recheck a mounted MCP App when its authority changes

## Context

A tool result contains text and may also contain an interactive document.
Terminating the server cancels pending actions and invalidates access to
the underlying bytes. A document already loaded in a browser can remain
visible, including a pending link confirmation. A restart can also expose
a running server with the same ID and a different session.

## Decision

Add the sensitive query `mcp.appAvailable` to contract 0.6. It reuses the
Core check for the producing step and blob under the current caller.
It returns a boolean and never allocates a frame, fetches HTML or spends
a gesture. Devices need the chat scope. Every read and action still
rechecks authority independently.

The renderer observes the query while the block is eligible. Keep the
current document through successful refreshes. If authority lapses or
cannot be confirmed, remove the document and dialog, display the existing
translated notice and preserve the text result.

## Consequences

Each mounted block adds a local check on relevant feed changes. A client
connected to an older Core without this capability displays the notice.
No persisted data or new connection is required.

## Alternatives considered

Server status alone cannot distinguish the original binding after a restart.
Re-registering on each feed change would create fresh origins and discard
local widget state. Re-reading the blob could transfer up to two MiB and
does not identify a unique producing step.
