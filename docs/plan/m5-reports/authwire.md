# MCP OAuth composition

## Wiring

Import `buildMcpAuth` from `src/core/api/compose/m5-auth`. Pass the kernel and
`{ secrets, launcher, catalogue, accountDraft }`. Resolve the launcher lazily.
Use the returned `auth` for credentials, cancellation and revocation and
`transport` for guarded connections. Stop consumers before awaiting `close()`.
The caller owns the launcher, database, vault and any injected test transport.

Import `localMcpVendor` from `test/fixtures/mcp-oauth/vendor`. Await the factory,
supply `connections: vendor.connections` to in-process Core overrides and use
`vendor.resource` as the HTTP server URL. The initial tool is `echo` with a
required string argument `text`. Change `data.tools` for the next listing.
Use `data.rejectOnce` for one 401, `data.insufficientScope` for a 403,
`data.scope` for the grant scope, and `data.elicit` for form elicitation.
Call `await vendor.close()` after shutting down the last Core.

## Verification

The first run `m5-aw-red` exposed a server sign-in path for account-managed
servers. After the ownership check, `m5-aw-check1` passed the five composition
cases and the related suites. The fixture exceeded the complexity limit and
its resource handler was split out for `m5-aw-check2`. That run passed 93
tests in 15 files with an eight-worker limit, Core type checking and ESLint
with complexity capped at 14. One Windows-only case was skipped on macOS.

The cases exercise real SQLite migrations, vault, launcher, OAuth manager,
guarded loopback transport and SDK dispatch. They restart the managers with
the same DB and vault. The browser and callback port allocation are simulated
with a local HTTP callback. Deployment CIMD, vendor access, system browser,
proxy deployment, native Windows launch, full process restart, account adoption,
run suspension and API routing are outside this composition suite.
