# 0172. Recover a terminal on the same host

## Context

A PTY client can end before the host disconnects. A running tmux session
can outlive that client and the Core itself. The terminal state machine in
L20 §4.3 requires an exited tab when the session is gone. A closed tab
must also stay closed if the host is offline.

## Decision

Only an injected host connection with a matching Workspace may run an
interactive host terminal. Bind each PTY to the connection's lifetime.
For POSIX hosts with tmux, create a detached session once and attach a
client through the PTY. Use the [tmux exact target syntax](https://man.openbsd.org/tmux.1)
with a name derived from the validated terminal id. On recovery, check
the workspace again and attach only to an existing session. A fresh
client starts a fresh output generation and needs fresh input approval.
Restart can reuse the name after the previous session is gone. Only a
successful creation establishes ownership. A name collision gives no
authority to attach to or kill the existing session.

Follow L20 §4.3 on POSIX without tmux. Closing the link ends that terminal
with a saved screen and unknown exit status.

Use the existing terminal row to retain the obligation to close a
session while offline. In the transaction that publishes deletion, drop
the screen reference and clear the title, paths, repo, worktree, timing
and size information. Retain the terminal id and host id. Store
`close:<hostId>:koda-<terminalId>` in `tmux_session` with an exited user
row and empty shell. The empty shell cannot occur in a valid terminal
view and keeps the row private even after restore clears `tmux_session`.
Regenerate the entire marker from valid ids before issuing any command
on the same host. Discard it after confirmed removal or absence. A
failed probe or a different host cannot complete the obligation.

## Consequences

The terminal module can recover after Core shutdown without exposing
the cleanup row to clients, history, approvals, limits or restart.
Sealing an import or restore removes the authority to clean up the
source host. Session cleanup needs a later connection to the original
host. M6 supplies the lifetime through controlled peers. M10 owns the
production transport, including Windows supervision.

## Alternatives considered

`new-session -A` would silently start a new shell after session loss.
An in-memory list would forget outstanding closes across a Core restart.
A separate table would need a migration and matching replacement rules
to preserve the same restore boundary.
