# ADR 0015 — Copy daily limits in the agent duplication transaction

Date: 2026-12-15 · Status: accepted

## Context

An agent may have its own daily budget. Dropping that override during duplication can give the
new agent a higher limit. The budget owner signs each inserted row under a fresh ID. The vault
requires that ID when preparing the write, before SQLite starts the transaction.

## Decision

The agents module asks the budget service to prepare the copy. The service reserves a new ID
and obtains a signing ticket when the source has an override and the vault is unlocked. It returns
a function that the agent owner invokes with the target agent ID in the insertion transaction.

The function reads the source's effective limit again. A changed source row identity, a vault
state change affecting the signature or a conflicting destination ID aborts the transaction.
The budget service retains ownership of the signature and storage format.

## Consequences

A failed insert rolls back the agent and its limit together. The copy inherits neither past
spending nor per-run overrides. An agent using the workspace default needs no new budget row.
With a locked vault, a duplicate permitted by L10 can inherit only the effective limit at or
below the compiled default. The row is unsigned until the next verified unlock applies L03 §5.14.

## Alternatives considered

- A separate budget command after the agent commit would expose a window with the wrong limit
  and could leave the agent without an override after a crash.
- Reusing the source signature would authenticate a different budget ID and agent.
- Refusing every duplicate while locked would also block safe copies of agents in ask mode.
