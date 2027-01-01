# ADR 0022 — Route desktop chat links through the existing renderer hash

Accepted on 2026-12-16

## Context

L06 §5.18 defines links to a conversation, one of its sessions or a message. Links can arrive
through user-authored or agent-authored content, command-line arguments and macOS URL events.
[Electron's application lifecycle](https://www.electronjs.org/docs/latest/api/app) can deliver
a URL before the app is ready and can add arguments to a second launch. A supervisor dialog
may be the only available window during recovery.

## Decision

Use the same narrow contract parser in main and the renderer. Accept a canonical conversation
identifier and at most one typed session or message selector. Main installs its listeners when
it acquires the instance lock. The most recent valid target before startup becomes the first
renderer hash. Later targets only change the hash on the application window, or open it again
when it was closed. The renderer resolves the target through the existing L06 queries.

Declare only the `koda` scheme in package metadata. Only production packages may ask the OS
to register it, and only after the OS reports an empty handler name. Preserve any existing
association. A failed lookup leaves registration alone.

## Consequences

The app can open a saved chat without a second Core, a new IPC channel or a renderer reload.
Neither a command nor an arbitrary destination can be encoded as a chat target. Each future
owner, including L13, must define its own checked route before it becomes reachable. Packaged
association and removal still require the installer checks in L29.

## Alternatives considered

Forwarding the raw URL to the renderer would make every receiver responsible for scheme and
input validation. Passing any user-provided URL to the window loader could leave the application
origin. Using the first available window could navigate a recovery dialog. Unconditional default
registration could overwrite the user's chosen application.
