# MCP Apps through the Core client

Run `CI=1 pnpm exec vitest run --project node src/core/api/compose/m5-app-client.test.ts`
after wiring the production MCP service, dynamic tools, approval bridge and content
resolver. The tests use `openTestCore`, `createInProcessClient` and `connectFakeOllama`
from `../testing` with a temporary desktop profile. Only the fixture process writes
`widget.trace` in its own temporary working directory. It records operation names
before returning results. The test profile acknowledges local execution so a host
without a sandbox can still exercise the execute-class approval.

- L15 AC 18 checks the default-off fallback in model history, the user notice in
  message blocks and the absence of a resource read on the peer.
- L15 AC 17–18 check the two audiences, live desktop registration, cross-window
  rejection, intersected connect origins, scoped device reads, gesture expiry
  and replay, and an app-only write with a tainted approval on the producing run.
  Stopping the peer while a second approval is pending must leave exactly one write.

The host boundary is `frames.resolve`. The desktop protocol adds the bootstrap
after this response. Native navigation, media, browser gesture provenance and the
paired browser sandbox require their own end-to-end runs. The in-process device
principal exercises RPC scopes without using a live relay.

## Before integration

On 7176a5d2, `m5-app-client-peer` passed 11 tests across four files. A temporary
control used `s8Fixture(createCoveredSigning)` to preview, enable and acquire this
peer, inspect the SDK metadata, invoke both tools and read the UI over stdio.
The trace was `inspect`, `read`, `save`. The other controls were S8, frame access
and the Apps module. The temporary direct control was replaced by the RPC tests.

In `m5-app-client-rpc1`, formatting, scoped ESLint and the Core TypeScript check
passed. Both composed cases reached `mcp.createServer` and failed there with
`rpc.not_found`. The base router lacked the service. All assertions beyond that
point require a run on the integrated tree. Neither result proves the full
desktop or paired browser flow.

## Integrated Core

All 2 client cases ran in the integrated router suite on macOS. The approved SDK peer served the resource and the nested action reached the expected decision. The peers were local fixtures. This does not establish live vendor behavior.
