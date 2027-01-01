# ADR 0044 — Enforce the renderer proxy on Linux and prevent DNS hints

## Context

With Electron 45.7.0 on Linux arm64, a widget request to its single permitted HTTPS
host failed with `ERR_MANDATORY_PROXY_CONFIGURATION_FAILED` before the local TLS
server saw a connection. The same session reported `DIRECT` for that URL and the
closed proxy for the blocked URL. Reinstalling the PAC and closing pooled connections
did not change the failure. The PAC was an in-memory data URL.

A separate lab check observed DNS lookups for both parser-inserted and dynamically
added hints despite the response header and the frame bootstrap's mutation observer.

## Decision

Disable DNS prefetch in Blink before the first renderer starts. Keep the header and
bootstrap. Use a fixed proxy on Linux with the existing closed endpoint, remove the
implicit loopback bypass and allow only exact validated HTTPS hosts on port 443.
Development adds its own origin and matching HMR socket. Keep the PAC on macOS and
Windows. Serialize changes and check each request against the issuing frame as before.

The HTML parser can request local assets while the frame URL is still empty.
Hold those requests until the navigation event or the existing lease check. Only
a live frame with the committed entry URL can receive the asset. Matching a
token alone would also grant access to an unconfirmed document.

## Consequences

Proxy settings remain a session-wide upper bound. A second frame cannot borrow
another frame's domain. Recheck the browser setting, loopback handling and actual
delivery on runtime upgrades using the [frame lab](../testing/frame-isolation.md).

## Alternatives considered

Accepting a direct fallback on PAC failure would open unauthorized destinations.
Checking only `resolveProxy` would miss the observed transport failure. Removing
hints after insertion alone allows DNS resolution to start first.
