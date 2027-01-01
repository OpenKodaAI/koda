# 0113. Bind account expiry to the rejected grant

## Context

Two grants for the same account can carry identical credentials. An authorization
event names the owner but cannot distinguish a superseded generation. The inbox
consumer can run after reconnection or after a sign-in decision has already closed.

## Decision

Use the issued header object to identify the generation. On terminal rejection or
refresh failure, the OAuth writer asks the account module through a composition
callback to expire the exact grant owner in its transaction. Reuse the account
transition for the activity row and durable failure. Deliver account events once
through the existing inbox cursor. Only a still-connected token warning needs a
direct write. A sign-in decision replaces the matching reconnect prompt.

## Consequences

The account is already expired when a run handles the error. The inbox can catch
up independently without mutating the account. The production dialer must pass
the challenge check and the authorization builder must supply the expiry callback.
No schema change or credential data in events is required.

## Alternatives considered

Expiring an account while reading the event could invalidate a replacement.
Delivering both the OAuth and account events would ask twice for one reconnect.
