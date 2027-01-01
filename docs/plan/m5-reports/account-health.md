# M5 account health scheduling

## Composition

Import `createIntegrationAccounts` from `src/core/integrations`. On the factory
result call `accounts.startHealth({ safeMode, vault: secrets.vault })` once the
account dependencies are ready. This replaces the periodic `checkIdle` call
proposed in the [account handoff](accounts.md). Manual callers can still use
`checkIdle()`. Await `accounts.close()` and close the OAuth owner before storage
and transport teardown. The OAuth owner controls shared in-flight rotations.

## Evidence

The baseline run `m5-health-red` reproduced an early probe with a null check
timestamp. The first implementation run `m5-health-green1` passed 78 tests in
13 files. ESLint then caught an unused test import. After cleanup,
`m5-health-green2` passed 78 tests, ESLint with a complexity limit of 15 and
the Core type check. Vitest reported eight workers. Both runs skipped the
opt-in account list benchmark. The tests use temporary SQLite, an injected
clock and local fixtures for account identity and OAuth.

L16 AC 37 covers the six-hour boundary, activity, duplicate triggers, staggering,
locked and safe modes, recovery, invalidation and shutdown. AC 10 and 37 cover
GitLab rotation across two grants, retry and priority over overdue probes.
Production composition, live vendors, independent review and CI are separate
checks. See [ADR 0115](../../adr/0115-account-health.md) for timing decisions.
