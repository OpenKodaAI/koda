# 0062. Bind OAuth destinations and grants inside the vault

## Context

Rotation must survive a process exit. An account can only be chosen after a
probe and a reconnect can discover a duplicate identity. The issuer's endpoints
can include private data and a mutable database row cannot authorize sending a token.

## Decision

Keep the public registration and grant indexes in SQLite. Put validated endpoints
and the owner, client, resource and secret references in a separate encrypted value.
Use a new vault owner for every prepared token generation. On adoption update both
account and grant in the same writer. On refresh compare the current generation with
the starting one and discard a result that lost a race to removal or replacement.

## Consequences

An unreadable binding or an old grant without one requires a new authorization.
A crash between vault writes and publication can leave unreachable staged secrets.
Clean up abandoned generations on startup. A refresh interrupted before publication
may need sign-in if the authorization server already invalidated the old token.

## Alternatives considered

Discovering endpoints again on restart would let changed metadata choose where
to send an existing refresh token. Updating vault values in place would expose a
partial rotation when one of several writes failed.
