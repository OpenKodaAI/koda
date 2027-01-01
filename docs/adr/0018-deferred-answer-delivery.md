# ADR 0018 — Confirm deferred answers before ending a desktop session

Date: 2026-12-15 · Status: accepted

## Context

A desktop approval or form answer waits up to five seconds for Undo. Starting the Core
shutdown before the renderer sends can leave the request unanswered even on a clean quit.
A renderer destroyed immediately after posting cannot show a refusal.

## Decision

Keep the existing quit confirmation. Before normal close, reload, backgrounding or shutdown,
ask each affected application window to finish sending its choices and await the results.
Send a fresh one-use reply port to the preload for every attempt. Only an acknowledgement
travels back. Approval ids and answers stay on the existing Core port. Each window shares
a pending exchange between concurrent close requests.

A refusal leaves the window open with its warning. After 1.5 s without confirmation, let
the person choose whether to leave anyway. Default to cancelling. During OS shutdown, skip
this dialog and deduct the exchange from the existing five-second deadline.

## Consequences

The Core still enforces the first valid answer and all authorization checks. A stale reply
cannot release another window or a retried close. Secure forms never enter the queue.
Renderer crashes and forced shutdown can still lose a held choice. The next session reads
the authoritative request state. Browser unload remains best effort.

## Alternatives considered

A fixed delay leaves delivery uncertain and slows every exit. Persisting drafts or sending
choices through main would copy user content and create new recovery and authorization rules.
