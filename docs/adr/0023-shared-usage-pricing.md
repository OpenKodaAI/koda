# 0023. One calculation for priced usage

## Context

The contract suite exercises the same service against the scripted transport and the Core.
A scripted cloud call needs to distinguish zero, unknown and a priced token count. The Core
already computes tier thresholds and rounds the sum of integer products once per ledger row.
The renderer cannot import Core modules.

## Decision

Put the pure steps 1–3 of L21 §5.3 in `contracts/lib/usage-cost`. Its only imports are types.
The usage module exports the same functions for existing callers. The mock transport supplies
its own fixture rules. Desktop views read the Core projection. Provider and runtime precedence,
price lookup and persistence stay in the Core.

## Consequences

The tests can assert an independently known amount on each transport. Tier selection, fee
arithmetic and rounding cannot drift between implementations. No RPC or database format changes.

## Alternatives considered

A second implementation in the scripted transport would duplicate tier and fee logic. A fixed
amount in a fixture would not respond to a change in model or usage. Importing the ledger from
the renderer would couple it to Core code and the database.
