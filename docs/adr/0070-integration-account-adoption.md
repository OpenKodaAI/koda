# 0070. Stage credentials before choosing an account

## Context

A vendor can return an existing identity after a new account request. A cancelled
request may finish an asynchronous identity call after another flow takes its place.
A duplicate grant can share a revocation domain with the original grant.

## Decision

Give each request an account reservation and a client-bound cancellable stream.
Keep the original account usable during the probe. Resolve the identity against
the catalogue id and configured site. Reject a reconnect if the identity, site
or selected region changed. For entries without an identity API, obtain the
display name from the user and use the reserved id for a multi-account entry
or the local singleton id for a single-account entry.

Validate the reservation again in the writer. A successful duplicate adopts
the existing account id and preserves the original links, creation time and
default. Never revoke the prior grant remotely during a replacement. Use the
OAuth writer for paired grants and the ordinary database writer for submitted
forms. Publish the terminal event only after the transaction commits.

## Consequences

Any pre-commit failure leaves the previous credentials and links intact.
An entry without a vendor identity API cannot prove two user-entered labels
represent the same external identity. Provider credentials stay in the vault.
The preview adapter retains only its own staging resources until commit or close.

## Alternatives considered

Choosing by a display name permits collisions and account substitution.
Inserting an account before the identity probe exposes partially connected
accounts and requires cleanup on every cancellation path.
