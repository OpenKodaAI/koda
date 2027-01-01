# 0195. Type check with the native TypeScript compiler

## Context

The Core project of `pnpm typecheck` holds the Core, the contracts and their
tests: about 4,900 files and 1.75 million types with the contracts of M10. The
compiler written in JavaScript needs 4.7 GB of heap and 57 seconds for it. Its
limit was 3 GB, and the check of M7 ended without memory. A limit of 8 GB would
move the problem to the CI machines with 7 GB. Two projects, one for the code
and one for the tests, would each load the same types again.

TypeScript 7 is the same checker written in Go. With one checker it does the
same work in 19 seconds and 2.8 GB. It reports nothing for the four projects,
as the old one does. `typescript-eslint` reads the API of TypeScript 6, which
TypeScript 7 does not have.

## Decision

`pnpm typecheck` runs `scripts/typecheck.mjs`. It starts TypeScript 7 for each
project, one after the other and with one checker. The package is the
development dependency `typescript-native`, an alias of `typescript` with an
exact version. `typescript` stays on version 6 for the lint rules and the
editor. This narrows point 8 of ADR 0001 and point 12 of ADR 0002 to those two
uses.

## Consequences

There are two compilers to update, and they can disagree about a new rule. The
type check is the one that decides. The binary comes from an optional package
for each system, so a system without one cannot run the check. macOS, Windows
and Linux on x64 and arm64 have one. When `typescript-eslint` reads the new API,
`typescript` moves to version 7 and the alias goes.
