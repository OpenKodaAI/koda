# 0020. Keep track of separate Linux sessions during shutdown

## Context

A command can start a second session. Bubblewrap itself does this when starting
a confined command. If the group leader exits first, a process outside the group
can still hold the output pipes. Then the process row stays open and the tool
pipeline correctly holds back a retry that would overlap the previous execution.

## Decision

Snapshot the Linux process tree before signalling the group, retain only its
members and descendants, and recheck each PID's start ticks and group membership
when sending a signal outside the original group. The three-second grace and
the wait for file reconciliation are unchanged.

## Consequences

Termination adds a Linux process-table scan. A process that has already exited,
a zombie or a reused PID is excluded. This is a best-effort tree snapshot. A
descendant that detached and was reparented before the snapshot is outside its
scope. Namespaces and the sandbox supervisor remain responsible for containment.

## Alternatives considered

Closing the pipes at the first exit would let a live command overlap its retry.
Increasing the test timeout would leave the same race in the desktop application.
