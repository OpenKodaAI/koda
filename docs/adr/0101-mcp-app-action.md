# ADR 0101 — Bind a frame action to its own step

## Context

An app can remain visible when its producing run has finished. A click may need
approval, and the user can revoke access while that approval is pending.

## Decision

Run each action through the agent tool pipeline on a fresh step of the original
run. Mark this decision as tainted while preserving the session scope. Give the action a private
approval wait and no model message. Bind it to the producing block, reviewed
server, account and live frame. Cancel pending actions on invalidation or restart.

## Consequences

An action can produce a tool audit and an approval without reviving a completed
run or adding a provider turn. An interrupted action requires a new gesture.
An uncertain side effect still requires human reconciliation.

## Alternatives considered

Restarting the model would manufacture a turn. Using the internal resource path
would omit the agent's tool decision and its approval.
