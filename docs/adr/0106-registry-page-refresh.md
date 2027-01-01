# 0106. Refresh expired registry pages within the launcher lifetime

## Context

A registry request may stall when offline. Waiting for that request before showing
a cached page makes discovery latency depend on network timeouts. A refresh can
outlive the search that started it and race database shutdown.

## Decision

Use the exact query and cursor as the cache key. Validate cached data before
returning it with its age. For a page at least 24 hours old, let one background
request for that key refresh the page. A miss waits for the guarded transport.
Keep cancellation connected to the caller and launcher. Check cancellation again
before writing validated data and drain requests before closing the database.

## Consequences

The current result can be stale. The next search sees a successful replacement.
A failed or cancelled refresh leaves the last valid result intact. Discovery
never approves installation or bypasses package integrity and consent checks.

## Alternatives considered

Blocking on expiry breaks the offline latency budget. Periodic refresh would
generate network traffic without a user search. Detached requests without a
launcher owner could write after shutdown.
