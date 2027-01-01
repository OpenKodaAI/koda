# 0102. Isolate child authority at Core composition

## Context

The sandbox backend shares one proxy port. A local MCP peer may outlive a
run, and its reviewed hosts can differ from every run's approved hosts.
MCP peers and forge login tools also have different environmental needs.

## Decision

Keep the existing supervisor and sandbox. Bind a snapshot of each server's
reviewed hosts to a distinct proxy listener credential. Retain address
filtering on the common dialer. Reject other hosts without creating a run
approval. Keep MCP-specific environment checks separate from ordinary
processes. Invoke forge tools only for an exact account host and keep their
output inside Core.

## Consequences

Closing a listener invalidates its credential and breaks its tunnels. A
sandboxed peer cannot borrow run grants. Login probes do not need a vault
entry or a shell. Test boots must provide isolated fixtures for login tools.

## Alternatives considered

One proxy per peer conflicts with the shared sandbox bridge. Reusing a run
identity grants unrelated hosts and misattributes events. Extending the
general process environment would expose other consumers to MCP-only names.
