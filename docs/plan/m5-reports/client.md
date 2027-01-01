# M5 HTTP client integration

The tests boot the headless Core with a local desktop client and temporary SQLite
profile. Use `openTestCore` and `createInProcessClient` from `core/api/testing` with
`localMcpVendor` from `test/fixtures/mcp-oauth/vendor` as the connection boundary.
The listener binds a real, dynamically allocated loopback port. The user-facing
contract streams `authFlow` and returns `previewTools` as a command result.

- L15 AC 7, 28, 36 and L03 AC 45 cover same-origin loopback discovery, client
  isolation, missing and wrong callback state, cancellation and fixture CIMD.
- L15 AC 8, 11, 12, 13 and 42 cover DCR reuse on reconnect, reviewed model
  dispatch, one 401 retry, a persisted interrupted refresh and server removal.
  The profile scan includes the event tables, session history and log files.
- L15 AC 43 covers a scope challenge, local sign-in, an inbox decision and
  resumption without replay.

The suite supplements the dedicated fixed-port, cross-origin, concurrent refresh
and issuer-policy tests. It uses synthetic credentials throughout and does not
exercise an external authorization server or a release metadata domain.

## Verification

Run the node project against `src/core/api/compose/m5-client-oauth.test.ts` after
the MCP facade and model dispatch are composed. Keep the fixture, vault and
router in place. The suite requires no contract or production change of its own.

On `91e6c7f9`, `m5-client-red1` reached the real `mcp.createServer` stub with
`rpc.not_found` in all three tests. No downstream behavior is proven by that
run. The first lint pass caught the loopback probe in the Core test. The
probe now belongs to the fixture alongside the simulated browser.

The follow-up command `m5-client-verify2` runs formatting, ESLint with a
complexity limit of 10, Core type checking, the existing authorization controls
and the three client tests. A green run still requires the integrated router.

## Integrated Core

All 3 client cases ran in the integrated router suite on macOS. The loopback peer saw the actual authorization flow, the client-scoped callbacks and the approved requests. The peers were local fixtures. This does not establish live vendor behavior.
