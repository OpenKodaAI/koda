# ADR 0019 — Isolate main's file reads from renderer network policy

Date: 2026-12-15 · Status: accepted

## Context

The renderer's CSP prevents a direct HTTPS image from loading. The Electron session also needs
an independent request filter (L03 §5.8). The current desktop stores first-paint preferences
and legacy data in the default session. Changing the renderer partition would hide those values
from the startup migration (L26 §2.4, L30 §5.10).

Electron's [network API](https://www.electronjs.org/docs/latest/api/net) sends `net.fetch`
through the default session and its request handlers. The main process needs to read built
assets through `file:` to serve `app://koda/`.

## Decision

Keep the renderer, custom protocols and permission handlers on the existing default session.
Apply one request filter to that session. Permit local schemes and, during unpackaged development,
the configured server origin and its matching WebSocket origin. Requests to remote image hosts
go through the Core's `koda-img:` handler. The renderer cannot read `file:` directly.

Use a separate in-memory `koda-main` session for the main process to read verified paths inside
the built renderer directory. No window receives that session.

## Consequences

Existing preferences remain available. Main-only network clients for updates and crash reporting
must use a separate session with the system proxy (L29). L14 will supply frame registrations.
A frame-specific connection requires a live registration before any HTTPS exception can apply.

## Alternatives considered

A dedicated renderer partition would need a storage migration. Allowing `file:` in the default
session would expose a broader capability than the renderer needs. Enforcing only the CSP would
leave the underlying session capable of issuing requests directly.
