# 0095. Bind the knowledge Git credential channel to one transfer

## Context

Knowledge reads use isolated Git processes. A credential must belong to the
requested account, HTTPS authority and repository. The process can request a
credential more than once. A helper must also work without Electron's Node fuse.

## Decision

Use a per-transfer private directory and a byte relay. Git supplies the path
with the protocol and authority. The Core checks all three and the current read
permission before answering each get. Stop on cancellation, disposal or the
120-second credential deadline. Never pass a token through a file, argument,
URL, or environment variable. POSIX uses a Unix socket and the system
netcat client. On Linux without that executable, use the system socat
client already needed for confinement. Both paths are absolute. Select a
relay once per request, before consuming any input. Windows uses a named
pipe with a temporary development relay.
The signed Windows relay remains a packaging gate for L29.

## Consequences

There is no credential cache. A missing relay cannot authorize a transfer.
The channel is local to the Core. Remote-host channels require the L24b
transport. Repository redirects remain disabled.

## Alternatives considered

Two FIFOs require a separate program to create them and can block shutdown
while waiting for a reader. A persistent socket would need a second mechanism
to bind the caller to a selected repository. Requiring a second installed
socket client on Linux adds a failure mode on hosts with only socat.
