# 0120. Carry manual revocation instructions through a wipe

## Context

Some credentials can only be revoked by the user at the vendor. Wiping a
profile removes the information needed to reconstruct a link from an opaque
account ID. The fresh profile replays the bounded wipe result through its
startup marker and audit event.

## Decision

Allow a failed integration step to carry a vendor identifier and a public
HTTPS management or documentation link selected by the Core. Use the same
field definitions for the RPC result, restart marker and strict audit event.
Exclude credentials, account names, private URLs, queries and fragments.
Keep the existing result size limits and ordering.

## Consequences

A retained failed row remains actionable on the first run after a wipe.
Older rows without these fields remain valid. The link grants no permission
to use a token or to open an external page without user action.

## Alternatives considered

Looking up the account on restart cannot work after deletion. Retaining the
credential for retry would defeat the wipe. An error string alone gives no
trusted target and would mix localized copy with a data contract.
