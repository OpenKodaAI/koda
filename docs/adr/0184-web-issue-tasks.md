# 0184. Keep web issue assignments in their originating simulator

## Context

The Code feature assigns an issue through a typed command. Its receipt links
to a worktree and a task. The web task board still reads its initial rows
through the legacy service. Following the task link used to show only the
board because that service had never received the assigned task. Loading
a second time also discarded the result of the read.

## Decision

The mock keeps the assignment and a task view in the same issue entry.
The command returns only its original receipt. A web window can read a copy
of these views and the selected fixture set through its own mock transport.
The lazy transport forwards this read only for the mock. The fixture lookup
accepts contract IDs without importing renderer build settings. Legacy
renderer callers check the target before converting a slug or a route. The legacy task
list and detail methods use that window's data. On subsequent visits the
board inserts new IDs and applies unseen assignment events once. Existing
titles, columns, comments and local changes survive.

## Consequences

Reassigning the issue reuses the same task ID. Switching to a new simulator
starts with its own data. There is no new RPC, storage or desktop fixture.
The desktop command still requires the work service described in L17.
When M7 connects the task queries, remove the optional mock read and the
legacy merge together. The same link tests must then cover both transports.

## Alternatives considered

Mutating the shared fixture list would expose an assignment to unrelated
windows or tests. Reseeding the board would overwrite local edits.
Implementing a second persistent task model here would fork the work
service before its schema and synchronization rules are in place.
