# 0011. Recover a lost external retry without storing authority

## Context

After an approval expires, Retry can queue a CLI turn that depends on an in-memory permission or
on raising a budget or limit approval again. After a crash the run looks like any other queued
run. Its old approval remains expired even when the user chose Continue without.

## Decision

Keep a single row in `approval_retry_waits` for each run awaiting one of those actions. Its only
column is a cascading run ID. Write it with the queue transition and publish the action to memory
after commit. Clear it on consumption, turn end, Stop, or when re-raising succeeds. On restart,
consume the remaining markers and apply L06 row 13b together before the scheduler can dispatch.
A paused run remains paused and resumes to the hold.

## Consequences

A failure while recovering leaves the marker in place for the next boot. A queued or interrupted
turn can require another user decision, but the database cannot authorize an operation. The tests
cover transaction rollback, loss before dispatch, loss during the turn, cancellation and pause.

## Alternatives considered

Replaying the grant from the old approval would restore authority across a restart. Inferring
Retry from a transition out of a hold cannot distinguish Continue without or a subsequent
consumption. Retaining the entire session log solely to infer this state would also bind a safety
decision to transcript retention.
