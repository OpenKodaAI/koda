# M5 local platform

## Composition

Import `buildMcpPlatform` from `api/compose/m5-platform`. Spread
`buildMcpPlatform(k, m3.procs, storage.blobs)` into the launcher dependencies.
Pass a fourth callback for registered project paths when the repository owner
is available. Without it, imports have workspace scope only. Use the guarded
transport for registry and runtime requests. Test boots also need to reject
external downloads at that transport boundary.

Import `buildForgeCli` from `api/compose/m5-cli`. Create it once per Core
with the same kernel and process area. Pass `cliAvailable` to the catalogue
and `cliToken` to native and account services. Await `close()` before database
shutdown. Stop MCP peers on emergency stop and close the launcher before
closing the shared proxy and sandbox.

## Verification scope

The fixture peer uses the SDK and a supervised pipe. The login tools are
local fixtures. The initial checks were `m5-lp-egress-red`, `m5-lp-cli-red`
and `m5-lp-platform-red`. The first demonstrated a run-only hostname reaching
the simulated upstream from an MCP listener. The other two identified the
missing composition modules.

The first combined run, `m5-lp-combined1`, reproduced ambiguous host
acceptance and import through a redirected test directory. The run also
caught a widened run listener type, a fixture id type and an overly complex
environment check. The follow-up `m5-lp-combined2` passed 239 tests with
nine skips across 39 files under an eight-worker limit. Core type checking,
lint on the touched TypeScript files and a complexity cap of 15 on the new
adapters and proxy passed. The SDK peer verified import, consent, startup,
environment, working directory, a tool call and supervised exit on macOS.

Windows batch execution, Linux confinement, vendor downloads, real CLI
accounts, the M6 repository provider and the complete application routes
were outside this run. The tests exercised Windows batch planning and
Linux target selection through explicit platform inputs.
