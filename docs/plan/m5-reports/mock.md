# M5 web transport and contract evidence

Use the existing `createMockCore` or `createMockTransport` exports from
`src/renderer/src/services/mock-core`. There is no production factory or
additional dependency. The typed map in `connections/index.ts` requires all
35 MCP and 20 integration handlers before registration. R1070 describes the
simulation boundary. The desktop must continue to exclude this module.

## Fixtures

The demo catalogue retains the legacy slugs. Use `fixtureId('acc', 'gh-acme')`
and `fixtureId('mcp', 'mcp-filesystem')` for stable identifiers. The empty
seed has catalogue metadata but no accounts or configured servers. A token
fixture accepts a submitted `integrations.connect` form targeting the catalogue
id. Wait for `needs-name` and answer through `nameAccount`. API credentials use
a separate one-field token form targeting the account id. MCP form fields are
checked at both draft stages and consumed only on create or update.

Fixture tools, progress and account probes exercise the UI without network,
vendor registration, installation or process execution. Tool review and
identity checks in the actual Core need their own evidence. No mock host,
live app frame or outstanding elicitation is attached to the contract seed.

## Composition

The [connection suite](../../../test/contract/m5-connections.contract.ts)
runs each enabled leg. The [capability check](../../../test/contract/m3-coverage.contract.ts)
compares the exact advertised set and versions against 361 paths in each
test build. The 55 connection entries include the `mcp.appAvailable` query.
The [headless scenarios](../../../test/contract/m5-servers.ts) use a fresh
home for import discovery and expect the offline registry and runtime
transports to reject. Keep them independent of public endpoints.

The [simulation cases](../../../test/contract/m5-simulation.ts) create a
question and a live document. The mock returns a validated result for 52
of the 55 paths. The three host grant operations return typed refusals.
The [combined matrix](../m5-contract-evidence.md) reports successful
responses and typed refusals separately for each leg. Only passing cases
contribute to coverage.

## Initial local evidence

The initial regression run `m5mock-red` caught the missing endpoints.
`m5mock-probe3` passed 182 web mock tests and reproduced a second regression
in the contract suite. A stale draft confirmation must yield a typed failure
inside the result. It must never proceed to launch a process.

`m5mock-ui1` passed three Chromium regressions for Git profile sign-in,
profile creation and form submission. These exercise the existing web UI.
End-to-end checks of the migrated screens and the real transport require
the integrated build. No production service or vendor callback was tested.

`m5mock-final1` passed scoped lint, complexity at most 15 in the new
connections module, project type checking, the contract project (185 passed,
178 skipped) and web mock tests (182 passed) with a maximum of eight Vitest
workers. The mock advertised 360 capabilities. Across the 54 new paths,
49 had validated output and five had only checked refusals. The latter are
the three host grant actions, app tool calls and elicitation responses.
Skipped cases provide no real Core evidence.
