# 0026. Read activity at the quit decision

## Context

The desktop receives activity updates at most once per 250 ms. A run can finish
or start between two updates. Relying on the last push can prompt on an idle
desktop or quit without confirming a running agent. Under load a completed
image request left the desktop waiting for an unexpected native confirmation.

## Decision

Use a bounded, read-only `activity.read` request over the existing private host
channel. Read the same counts as `system.activity` directly from the running Core.
Validate the result and fall back to the latest trusted notification on error.
Keep the existing tray debounce and skip this read during OS shutdown.

## Consequences

A user quit or last-window close needs one extra local round trip with a two-second
limit. If the Core is unresponsive the last notification can still be stale.
The snapshot covers committed activity at the time of the read. It does not lock
the scheduler. The existing confirmation and answer flush still precede a drain.

## Alternatives considered

Waiting for a fixed delay cannot guarantee a current count and makes every close slower.
Allowing an extra procedure on the internal RPC client widens its two-procedure grant.
Polling on every feed change would read the counts even when nobody is quitting.
