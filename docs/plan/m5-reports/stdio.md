# S8 stdio review

## Composition

The isolated test in `src/core/api/compose/m5-s8.test.ts` uses
`createMcpLauncher` and `createMcpDialer` from `src/core/mcp`. The test helper
in `test/fixtures/mcp-launch/s8.ts` connects `createDiscovery` and
`createReviews` from `src/core/mcp/tools/{discovery,review}`, the Core inbox,
and the covered-row signer. Keep the launcher and dialer callbacks on the
same discovery instance. The reviewed SDK child updates its tool description
on its first call. A fresh spawn would return the first result again.

Use `writeS8Import` with the isolated test home under the current MCP profile.
It writes a Claude user config pointing at Node and `s8-server.mjs`. All paths
are local. No account, external server, package installation or shell is needed
during the test.

## Evidence

The initial `m5-s8-red` run failed both cases before the SDK peer existed.
On macOS, `m5-s8-run` passed both platform cases. The separate client case
confirmed remote denial and reached `rpc.not_found` at the local
`mcp.scanImports` call on the uncomposed baseline. The client case is held
for integration. Its later model and guardrail assertions remain unverified.

`m5-s8-verify` passed 53 tests in 13 files with one Windows-only skip and
a local cap of eight workers. Both S8 cases ran without skips. The run included
the existing platform, launch, review and discovery suites, Core TypeScript,
and ESLint with a complexity ceiling of 12 including the SDK script and
the separate client case.

The two new cases exercise parts of L15 AC 5, 19 and 22. The real launcher
and SDK share a supervised child. The isolated test calls the SDK client
directly after checking the signed projection. It uses a test sandbox status
and a direct SDK request callback. It verifies neither the production model
dispatcher nor OS confinement. Linux and Windows execution, the full client
path and the global gate still require integration verification.
