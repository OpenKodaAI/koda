# ADR 0016 — Archive an agent and cancel its work atomically

Date: 2026-12-15 · Status: accepted

## Context

A paused agent can have a held DM that becomes eligible as soon as the agent leaves the
paused state. Archiving also checks whether the agent is the workspace lead. Cancelling
runs in a separate transaction could leave a refused archive with cancelled work.

## Decision

For archiving, every non-terminal run counts as active. The agents module starts a write
transaction, checks the lead rule and passes the transaction to the engine when the user
requests cancellation. The engine applies its existing system-stop transitions to the
runs and their descendants. The agent can enter the archive only once no run remains active.
Changing the onboarding selection cannot authorize cancellation, so deselecting a busy
starter fails with `agent.busy`.

The writer releases live messages and timers after commit, when the engine also aborts the
drivers. A rollback preserves the original stream, approval and run together.

## Consequences

The operation holds a single SQLite write lock while the engine cancels the affected runs.
It never waits for a model, a tool or a subprocess inside that transaction. Agent deletion
retains its own restartable cascade. Pausing an agent still lets running work finish.

## Alternatives considered

A scheduler check alone would leave work waiting indefinitely or make it restart after
unarchive. Cancelling before archive in a separate write could lose approvals and queued
work on a lead refusal or a failed agent update.
