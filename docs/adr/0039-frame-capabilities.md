# ADR 0039 — Bind frame reads to an immutable snapshot and a window

## Context

A local page may reference sibling files. Reopening those paths for later requests could
show bytes from a different version or from a newly linked file. Equally, a renderer may
have more than one frame active. A server's connect permission belongs to one frame only.

## Decision

The Core mints random capabilities scoped to the authenticated window client. A page token
captures the selected entry blob and copies eligible siblings through verified handles.
Small files share a memory budget. Larger snapshots spill to one exclusive file opened
inside the private cache. The Core unlinks it before writing any page bytes, keeps a
workspace reservation while the handle lives and serves bounded chunks by offset.
The ten-minute expiry is absolute for desktop page snapshots.

A separate frame registration holds one self-contained document. The Core checks access
at registration, mount and renewal. An MCP resource supplies its own approved connect
list. An artifact has no connect list. The private lifecycle distinguishes initial mount,
heartbeat and unmount. A lost heartbeat cannot extend access. The app and device use the
same policy and first script from the contracts package.

## Consequences

New files and replacements cannot change an active snapshot. The Core closes descriptors
and releases reservations at expiry or shutdown. An unexpected process exit leaves no
named content to rediscover. If the filesystem cannot unlink an open file, the operation
fails before any bytes are written. Device inlining shares the bounded preview worker and
asks for authorized relative names through a dedicated channel. It never receives a path
to the user's output folder.

## Alternatives considered

An allow-list of paths retained after mint would still permit a subsequent replacement.
Reading a whole directory into memory would let a large media collection exhaust the Core.
A persistent cache of loose files would require recovery, access checks and secure cleanup
after crashes. Client-provided connect lists would bypass the server's approval policy.
