# 0186. Split the work module by owner and share one event consumer

## Context

Tasks, automations, event intake, trackers, bridges and routines come from
two logic chapters. They depend on each other, on the engine and on
integrations, and several people write them at the same time. One module with
one entry file would put every change in the same place. Six of them also
react to stored events, and the inbox already had its own loop for that with
its own position, retry and rebuild.

## Decision

Put the areas in `core/work/<area>/`, each with its own public `index.ts` and
`ports.ts`, as `core/code` does. Areas meet only in the composition. Channels
stay in the engine, because they share its queue and scheduler. Delivery of
notifications has a module of its own.

Move the event loop to `core/db` as `WorkEvents`. A consumer gives a name, the
events it reads and a handler. Each event and the position after it commit in
one transaction. A handler that fails three times is skipped with a warning.
Positions live in one table, `event_cursors`, whose lowest value limits the
trim of the event log.

## Consequences

An area can be built and tested without the others. A crash between two events
repeats nothing and loses nothing. A consumer without a position either starts
at the newest event or rebuilds its state, and must say which. A slow handler
delays the consumers registered after it. The activity projection keeps its own
loop, because it prunes for each batch.

## Alternatives considered

One `core/work` module would be simpler to find but would be edited by eight
owners. A loop in each consumer repeats the part that is hardest to test. An
in-memory subscription loses events in a crash.
