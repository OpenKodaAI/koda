# 0071. Separate revocation attempts from physical removal

## Context

Revocation can time out, a remote host can be unreachable and a copied
credential may require manual action. A wipe needs a result per account
before storage deletes data.

## Decision

On disconnect block dispatch for that account and stop its client. Attempt
vendor and host revocation outside the writer with injected deadlines.
Run task detachment, owned secret cleanup, recording of unresolved host
obligations and default promotion inside the policy owner's removal transaction.
Preserve an outstanding obligation by label after account deletion. A wipe
uses the non-deleting revocation port and returns failures to storage.

## Consequences

Local deletion does not prove that a vendor accepted revocation. A surviving
host obligation records the need for action without requiring a live connection.
A successful vendor revoke can precede a failed local commit. The next health
probe must treat an unusable credential as requiring sign-in.

## Alternatives considered

Holding the database writer while contacting a vendor stalls unrelated work.
Deleting every related row loses the reminder to rotate copied credentials.
