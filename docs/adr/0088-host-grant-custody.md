# 0088. Separate host grant custody from desktop refresh

## Context

An offline host may rotate its own refresh token or lose the reply to its first put.
A disconnect may also finish while deletion on the host is still pending.

## Decision

Give each host authorization its own generation and vault owner (`host` with an
`ihg` id). Stage the encrypted initial token and public registration, then publish
the reference and owed state together after checking the account again. Discard a
failed stage. The link owns the installed scope, delete queue and acknowledgement.
The desktop only resolves that sealed value for the initial put and family revocation.

## Consequences

A lost acknowledgement can be retried by generation. Vault loss requires a new
authorization. A manually revoked grant stays visible after account deletion until
the user confirms. The coordinator must supply evidence of independent family
revocation before enabling an endpoint. A crash during staging may leave an
unpublished secret, so startup cleanup must be restricted to unreferenced owners.

## Alternatives considered

Sharing desktop refresh state lets two machines invalidate one another. Waiting
for a live host to revoke at the vendor leaves access open after device loss.
