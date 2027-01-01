# 0067. Change account links and grants together

## Context

A permission depends on a signed grant and on membership of a particular account.
Waiting for the vault anchor can yield to account removal or another editor.

## Decision

Prepare all changed keys together. Compare the observed state again in the
SQLite writer, including the effective grant and the membership set. Publish
change events only after commit. On disconnect, retire the grants losing their
last account through the same deletion ticket as the account operation.

## Consequences

A stale mutation fails with a conflict. A locked vault can accept reductions
through the existing overlay. A membership alone never authorizes a call.

## Alternatives considered

Independent writes could expose a previous grant to a newly linked account.
Holding the writer across the vault request would block unrelated work.
