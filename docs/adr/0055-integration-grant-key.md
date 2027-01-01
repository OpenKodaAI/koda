# 0055. Bind both parts of each signed integration grant

## Context

A grant belongs to one integration and one agent. The row integrity protocol uses
one key for verification, the version history, locked reductions and revocations.
Using either column by itself would let distinct grants share an identity.

## Decision

Keep the two-column primary key. Derive an indexed virtual column `grant_key` from
`json_array(integration_id, agent_id)` in that order. An integration key and an
agent id are strings. Writers prepare the same string by serializing the pair as
a JSON array. SQLite derives the key again on every read. Register this column
with the existing verifier. Sign access, ask-first and reply-in-place in order.

## Consequences

Changing either identifier invalidates a copied signature. Missing rows withhold
authority. An unverifiable row resets to off, ask-first and no exception for
replies. Registry tests must inspect generated columns with `table_xinfo`.
Earlier migrations retain their checksums.

## Alternatives considered

A mutable surrogate id would need independent protection against reassignment.
Encoding composite keys in every registry operation would expand the scope of
the protocol change to unrelated owners. A generated column reuses the existing
single-key protocol with no extra state to reconcile.
