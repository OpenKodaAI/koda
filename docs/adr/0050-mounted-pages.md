# ADR 0050 — Keep a loaded page independent of later grant requests

## Context

The same page can appear in chat and in the agent gallery at once. A snapshot
belongs to one Core client and expires after ten minutes (ADR 0039). A user may
still be editing a form inside the first page when a second viewer opens.

## Decision

Each desktop viewer subscribes to the shared frame query until it obtains a
document, then retains that document for the current selection. A new viewer
checks the grant independently. A request starts its lifetime when sent over a
ready port. Close retires reusable grants and cancels outstanding requests even
when the replacement client reports the same profile and feed position.

## Consequences

Expiry, reconnect and another viewer's refresh leave the loaded document intact.
The Core continues to check each new resource request. Refresh replaces only the
requesting viewer's document after a successful response. A data set change
still reloads the whole renderer. The renderer stores no grant on disk.

## Alternatives considered

Keeping the shared query subscribed for the life of the document can reuse an
expired grant or reload every viewer together. Minting on every mount forfeits
reuse of valid snapshots and copies sibling files unnecessarily. A periodic
renewal would cause background work even for pages that need no further reads.
