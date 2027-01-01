# 0139. Keep terminal ownership with the PTY process

## Context

[ADR 0136](0136-terminal-and-adapter-dependencies.md) fixes the native packages.
Desktop and standalone Cores must share terminal semantics. Neither renderer
liveness nor terminal floods should determine Core liveness.

## Decision

Give one host to each Core generation. Main transfers opposite ends of a
private channel to two utilities. A standalone Core lazily forks an equivalent
Node process with a private IPC channel. Validate both directions. Number
operations within a host generation. On disconnect, reject pending spawns,
settle live readers and discard the channel. Restart with backoff. A new
generation cannot inherit an old handle.

Only a dedicated terminal Workspace accepts interactive requests. Its caller
supplies an L03 environment. Never route a tool or sandbox request through
this channel. Keep native handles, intake throttling and xterm in the child.
Retain the parser until the Core reads the final snapshot and releases it.
Bound outstanding host output independently of each subscriber's credit.

## Consequences

A host failure ends the local session. Clients can replay committed history
and open a new shell. Shutdown must finish terminal drains before database
closure. The packaged product requires a sibling pty-host.js entry.

## Alternatives considered

Pipes lack terminal discipline. A worker thread would share the process
failure domain with Core. An Electron-only implementation would leave the
headless CLI dependent on Electron.
