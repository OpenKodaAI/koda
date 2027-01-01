# 0017. Keep image permissions in the Core

## Context

A window remembered host grants locally. Another window could miss both a grant and
its revocation. Remembering a click by URL also let a different message reuse it.

## Decision

All windows subscribe to the same list of grants through the vault feed. The contract
shares the pure hostname and path checks with both transports. A one-time token belongs
to a single displayed image. The Core checks every request, including cache hits, and
records each grant change in the audit log in the same database transaction.

## Consequences

An unknown session needs explicit consent. A user can revoke even a built-in prefix.
A failed query cannot authorize a new automatic fetch. Each additional image shares the
window's existing query result. Previously downloaded content stays in the local cache
until eviction but the proxy checks the current grant before serving it.

## Alternatives considered

A window-level or local-storage list would require a separate revocation protocol.
Preloading images in order to test permissions could disclose the user's address.
