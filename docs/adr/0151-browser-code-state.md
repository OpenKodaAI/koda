# 0151. Keep Code simulations inside each browser Core

Accepted · [L30 §5.2](../spec/logic/L30-renderer-data-layer.md) · [L20](../spec/logic/L20-code.md)

## Context

The web build needs to exercise the same Code controls and stream readers as
desktop. It has no Git checkout, shell, user credentials or provider account.
Several windows can be attached to one mock Core. Static demo data cannot show
what a command changed or distinguish a retry from a second command.

## Decision

Create one in-memory project and terminal model per mock Core. Seed the model
from a copy of the web fixtures only on the demo path. Reuse the existing
window-scoped picker, clock, simulator, command receipts, feed and stream
registry. Derive views, including the terminal count, from that model. Use
the procedure definitions for client types and validate responses in the
contract tests outside the renderer.

## Consequences

Mutations survive a reconnect within one Core and disappear with that Core.
Script and terminal actions model observable outcomes without running local
processes. Real Git and PTY behaviour still needs independent integration
tests using an isolated home.

## Alternatives considered

Feature-owned fixture stores would diverge between panels and bypass the
contract. A mock that invoked host tools would make the web build depend on
desktop privileges and could act on the developer's machine.
