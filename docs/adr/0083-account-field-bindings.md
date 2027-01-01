# 0083. Bind connection fields to the account lifetime

## Context

Two methods of the same type can need different headers and endpoints.
A user may close the setup form immediately after connection. The form and
its retention period cannot serve as an account's credential map.

## Decision

Save the selected method index and the names and vault references of its
fields in one account-owned record. Require a nonnegative index and a JSON
object with unique keys and reference-shaped strings. Check ownership and the
method against the current catalogue before use. No credential value belongs
in the mapping.

## Consequences

Commit the mapping and the account together. Reconnect replaces the mapping.
Deleting the account removes the mapping. Detached or reordered credentials
require renewed authorization when the configured method no longer matches.

## Alternatives considered

Recovering the latest form loses its binding after expiry. A single reference
does not distinguish a token and a second required header.
