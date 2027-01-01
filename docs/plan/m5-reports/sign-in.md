# MCP sign-in during model calls

## Composition

Import `createMcpSignIn` from `src/core/api/compose/m5-sign-in`. Pass the
kernel and `{ m3, engineRuns, runner, inbox }`. Inject its synchronous
`signIn(target, caller)` into `createMcpAuthorization` from `src/core/mcp`.
Use a late adapter if OAuth is constructed before the runner. Pass
`authorize(operation, target, signal)` to the protocol request hooks for
OAuth 401 after refresh and 403 insufficient scope. Include the reviewed
`target.peer` with `serverId` and `configHash`. Call `recover()` after engine
recovery and `close()` before the database closes.

Use the existing `mcp.startAuth` server flow or `integrations.startConnect`
reconnect flow. Neither background work nor a standalone account draft
can answer a model challenge. The inbox carries an internal link. Keep
both the server review and the account reconnect action available. At most
one active challenge per owner can claim a local authorization. Another
call encountering the same pending challenge fails with `mcp.auth_required`.
The failed call is never automatically replayed.

## Evidence

The OAuth, review, composed inbox and managed review regressions reproduced
in `m5-su-oauth-red`, `m5-su-ui-red`, `m5-su-compose-red` and
`m5-su-managed-red`. The first combined run `m5-su-check1` exposed a
loopback fixture policy error and a test import violation. After correcting
the fixtures, `m5-su-check2` passed 157 tests across 19 files, both Core
and renderer type checks, and scoped lint. The additional account draft
regression failed in `m5-su-draft-red`. After isolating standalone drafts,
`m5-su-final` passed 215 tests across 29 files, Core type checking,
scoped lint and formatting checks. Both runs used at most eight workers.

The composed fixture uses a temporary Core, a scripted model and a fixture
tool calling the production sign-in adapter. It exercises real grant
storage and a loopback authorization server. The account fixture stages
and adopts grants directly. The production dialer and router, full account
probe, widened successful grant and Electron navigation need combined-tree
verification. No live vendor or user account was used.
