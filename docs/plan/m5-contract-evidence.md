# M5 connection contract evidence

## Recheck after the second review

At `c7819362`, the matrix observed 370 passing cases and 1
skipped. All 13 connection cases passed. The new
[`mcp.appAvailable`](../../src/contracts/rpc/mcp.ts) query returns a boolean.
Both sides validated the result. Its [composed client test](../../src/core/api/compose/m5-app-client.test.ts)
also checks a live binding, a different step and the stopped server.
The [session-bound resource case](../../test/contract/m5-servers.ts) now
checks a pending upload and its bytes. The previous inline read without
a session remains covered.

| Scope                | Paths | Output or frame on both | Output or frame on mock only | Refusal only on both |
| -------------------- | ----: | ----------------------: | ---------------------------: | -------------------: |
| Production           |   358 |                     302 |                           33 |                   23 |
| M5 within production |    55 |                      37 |                           15 |                    3 |
| Test hooks           |     3 |                       3 |                            0 |                    0 |
| All registered       |   361 |                     305 |                           33 |                   23 |

Of the 55 procedures introduced in 0.6, 52 returned data on the mock
and 37 on the Core in this matrix. The three refusals on both sides
require the M10 host producer. A successful response can exercise a
negative business case, such as unavailable content. Confirmation of
a real action requires the linked behavior tests as well.

When the draft picker began cancelling stale resources, the generated
[ten-command list](../../test/contract/behaviour.list.json) became stale.
The [generator](../../scripts/contract-top-commands.ts) found four uses
of `uploads.cancel`. Regenerating the list moved that command from ninth
to fifth place. All ten entries remained in the list. The [behavior
suite](../../test/contract/behaviour.contract.ts) passed 31 cases,
including the [upload cancellation](../../test/contract/context-behaviour.ts)
on both transports.

## Integrated simulator and Core

At `0ab3f7f2`, the combined matrix recorded 370 passing tests and 1
skipped. All 13 connection cases passed. There were 360 distinct procedures
on each leg. The 54 M5 procedures produced validated output or stream data on
51 mock paths and 36 Core paths. Three host paths remain refusal-only in the
mock. This distinction matters for the M10 retest.

The [capability check](../../test/contract/m3-coverage.contract.ts) compared
the complete `path@since` list in each `system.hello` reply to the manifest.
It also compared the entire set introduced in 0.6 against connection
metadata. The [mock implementation map](../../src/renderer/src/services/mock-core/implemented.ts)
includes context and connection versions and exposes exactly three extra
paths in the test build. The [shape tests](../../test/contract/m1-shapes.contract.ts)
check the mock versions against the same manifest.

| Scope                | Paths | Output or frame on both | Output or frame on mock only | Refusal only on both |
| -------------------- | ----: | ----------------------: | ---------------------------: | -------------------: |
| Production           |   357 |                     301 |                           33 |                   23 |
| M5 within production |    54 |                      36 |                           15 |                    3 |
| Test hooks           |     3 |                       3 |                            0 |                    0 |

## First integrated peer run

The merge of `0ce25637` into `53554146` was tested on macOS arm64 using the
[procedure reporter](../../test/contract/matrix-reporter.ts). Of 369 tests,
368 passed. The PWA build case belongs to M10 and was skipped. All 41 test
files passed. The resulting commit, `d348bfd3`, also passed the 11
connection cases in a separate Debian arm64 container with external networking
disabled. That targeted run does not cover other contract files.
The combined run covered 360 paths per leg with 304 validated
outputs or stream frames on both. Production excludes three test-only paths.

| Scope                | Paths | Output or frame on both | Output or frame on mock only | Refusal only on both |
| -------------------- | ----: | ----------------------: | ---------------------------: | -------------------: |
| Production           |   357 |                     301 |                           31 |                   25 |
| M5 within production |    54 |                      36 |                           13 |                    5 |
| Test hooks           |     3 |                       3 |                            0 |                    0 |

An unavailable native host or an unknown identifier can cause a documented
refusal. An open iterator, a missing handler, `rpc.not_found`, `core.internal`
or `core.unavailable` alone cannot answer a path. A partial run at `53554146`
passed its ten tests and still exited with status 1 because 301 paths lacked
a qualifying response on at least one leg. This control used matching test
bundles. A separate attempt using a previous Core build rejected the new
edit precondition as invalid input and cannot establish matrix completeness.

```sh
pnpm test:contract:real --reporter=default --reporter=./test/contract/matrix-reporter.ts
```

## Permitted paths in the headless matrix and complementary tests

The [current manifest](../../src/contracts/connection-meta.ts#L47) lists 35 MCP
and 20 integration procedures. At `0ce25637` there were 34 MCP procedures,
before the availability query was added. The focused [connection
suite](../../test/contract/m5-connections.contract.ts#L10) passed all 11 tests
at that revision. Each leg answered **54 of 54**. The
[validating client](../../test/contract/validating-client.ts#L96) recorded outputs
or frames on 49 mock paths and 36 Core paths, including **36 on both**. The
remaining 18 Core paths had typed refusals alone (8 MCP and 10 integration).

These are counts of distinct paths in passing tests from Vitest's JSON
`meta.rpcCalls`, scoped to this file. The [counting rules](../../test/contract/matrix.ts#L120)
allow a domain refusal to answer a path. A validated response can carry a
failed operation. The full contract suite is a separate check.

**Composed** means a client calling desktop Core in process. **Electron** drives
the application. **Module** calls a service directly with fixture dependencies.
These complementary tests are source references outside the focused counts.
All external peers here are local or simulated.

### Five original refusals and the two new mock scenarios

At `d348bfd3` all five paths had only typed refusals on both legs.
The new [mock cases](../../test/contract/m5-simulation.ts) answer a pending
question and read through an active frame. Both use the originating window.
The [connection contract](../../test/contract/m5-connections.contract.ts) still
requires an exact list of [three host procedures](../../src/renderer/src/services/mock-core/connections/accounts.ts#L205)
with refusals only. A host with installed autonomy depends on M10. The
corresponding Core paths have the following complementary evidence.

| Procedure                              | Permitted case                                                                                                                                                                                                                                                           | Boundary                                                                                                                                                                                             |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mcp.appToolCall`                      | [Electron](../../e2e/electron/mcp-app.electron.ts#L155) asks for approval after a fresh gesture, displays the saved result and cancels a pending save on stop. [Composed](../../src/core/api/compose/m5-app-client.test.ts#L181) checks one SDK save and rejects replay. | Local widget, simulated model and device principal. Paired PWA is due in M10.                                                                                                                        |
| `mcp.respondElicitation`               | [Composed](../../src/core/api/compose/m5-elicitation-client.test.ts#L172) accepts one validated form, resumes the run, handles cancel and rejects late answers. A [URL decision](../../src/core/api/compose/m5-elicitation-client.test.ts#L234) opens once.              | Stdio SDK fixture and fake external opener.                                                                                                                                                          |
| `integrations.authorizeHost`           | [Module](../../src/core/integrations/hosts/hosts.test.ts#L90) records a missing acknowledgement, rebuilds the service and retries to active state.                                                                                                                       | [Simulated link and issuer](../../src/core/integrations/hosts/testing.ts#L111). [Desktop composition](../../src/core/api/compose/m5-connections.ts#L89) omits the link and host authorization ports. |
| `integrations.revokeHostGrant`         | [Module](../../src/core/integrations/hosts/hosts.test.ts#L175) records revocation owed on endpoint failure. Retrying the underlying service removes only the selected grant.                                                                                             | The direct command covers deferral. The retry uses the injected issuer.                                                                                                                              |
| `integrations.confirmHostGrantRevoked` | [Module](../../src/core/integrations/hosts/hosts.test.ts#L114) clears a manual obligation after key mismatch and account removal.                                                                                                                                        | Local database confirmation. The remote revocation itself remains unverified.                                                                                                                        |

### 13 more procedures with only a Core refusal

The mock adds [server cases](../../test/contract/m5-servers.ts#L192) and
[account cases](../../test/contract/m5-accounts.ts#L90). The table identifies the scope of the
corresponding Core tests.

| Procedures                                                        | Complementary case                                                                                                                                                                                                                                                                                                             | Boundary                                                                                   |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| `mcp.searchRegistry`                                              | [Module](../../src/core/mcp/launch/registry.test.ts#L42) serves a cached page and [refreshes](../../src/core/mcp/launch/registry.test.ts#L52) stale results.                                                                                                                                                                   | Seeded cache and simulated registry response.                                              |
| `mcp.startAuth`, `mcp.authFlow`, `mcp.cancelAuth`                 | [Composed](../../src/core/api/compose/m5-client-oauth.test.ts#L96) checks completion and [owner cancellation](../../src/core/api/compose/m5-client-oauth.test.ts#L136) while another window is denied.                                                                                                                         | Loopback OAuth and simulated browser.                                                      |
| `mcp.confirmAuthIssuer`, `mcp.provideAuthClient`                  | [Issuer confirmation](../../src/core/mcp/oauth/accounts.test.ts#L65) and [manual client entry](../../src/core/mcp/oauth/index.test.ts#L162) resume flows to completion.                                                                                                                                                        | Module with [fixture authority and browser](../../test/fixtures/mcp-oauth/harness.ts#L11). |
| `integrations.nameAccount`, `integrations.checkAccount`           | [Module](../../src/core/integrations/accounts/connect.test.ts#L96) names a staged Datadog account and probes its region. [GitHub recheck](../../src/core/api/compose/m5-ownership-health.test.ts#L108) restores connected status.                                                                                              | Direct accounts service with injected MCP or HTTP responses.                               |
| `integrations.setDefaultAccount`, `integrations.setAccountAgents` | [Composed](../../src/core/api/compose/m5-tools-native-retry.test.ts#L86) links a second account. A [default change](../../src/core/api/compose/m5-tools-native-retry.test.ts#L120) prevents a retried write on the former account. [Module](../../src/core/integrations/accounts/removal.test.ts#L25) checks the default flag. | Fake GitHub identities and write transport.                                                |
| `integrations.disconnectAccount`                                  | [Composed](../../src/core/api/compose/m5-notion-client.test.ts#L125) disconnects during a read, checks detachment and counts revocation requests.                                                                                                                                                                              | Local Notion and OAuth fixtures.                                                           |
| `integrations.setAllowOnHosts`                                    | [Module](../../src/core/integrations/hosts/hosts.test.ts#L14) accepts a single-use challenge, records a copy delivery and tracks removal owed after opt-out.                                                                                                                                                                   | Simulated host link.                                                                       |
| `integrations.setApiCredential`                                   | [Module](../../src/core/integrations/policy/scopes.test.ts#L171) attaches and clears a scoped API credential. [REST browsing](../../src/core/api/compose/m5-knowledge-rest.test.ts#L6) uses the policy directly.                                                                                                               | Injected identity probe and REST responses.                                                |

### 11 additional Core paths with validated outputs or frames

The [real-only case](../../test/contract/m5-connections.contract.ts#L79) runs an
[SDK stdio peer](../../test/fixtures/mcp-launch/contract-peer.mjs#L7) under the
headless Core. Without that case, the other ten tests at `0ce25637` had
25 paths validated on both legs. The added case recorded 18 outputs, one log
frame and two typed refusals across 18 distinct procedures. Seven already
had validated Core data. The [mock](../../test/contract/m5-servers.ts#L192)
uses its own fixtures.

| Procedures                                                                  | Headless Core observation                                                                                                                                                                                                                     | Complementary evidence                                                                                                                                                                                                                                                       |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mcp.applyImport`                                                           | [Import](../../test/contract/m5-peer.ts#L13) creates a disabled server requiring consent and preserves the temporary Claude file.                                                                                                             | [Composed import](../../src/core/api/compose/m5-import-client.test.ts#L76) compares six sources byte for byte with injected project roots.                                                                                                                                   |
| `mcp.previewTools`, `mcp.logs`, `mcp.start`                                 | [Lifecycle](../../test/contract/m5-peer.ts#L83) checks refusal before consent, the held tool list, an actual stderr frame after stop and a running server after start.                                                                        | [Composed log](../../src/core/api/compose/m5-s8-client.test.ts#L198) checks marker removal. [Kill switch](../../src/core/api/compose/m5-kill-switch.test.ts#L6) covers three live servers.                                                                                   |
| `mcp.restart`, `mcp.reviewTools`, `mcp.setToolEnabled`                      | [Restart](../../test/contract/m5-peer.ts#L59) discovers an extra tool registered only at startup. The tool stays pending until review with the current hash. The stale hash fails. Disabling the original leaves only the new tool available. | [Desktop restart](../../e2e/electron/mcp-management.electron.ts#L151) requires the exact second child trace with the rotated setting. [Composed review](../../src/core/api/compose/m5-s8-client.test.ts#L173) covers a changed definition and restoration to model requests. |
| `mcp.listResources`, `mcp.readResource`, `mcp.listPrompts`, `mcp.getPrompt` | [Content](../../test/contract/m5-peer.ts#L38) checks nonempty metadata, the exact inline text and a prompt response containing the supplied argument.                                                                                         | [Module](../../src/core/mcp/tools/content.test.ts#L40) checks cursor ownership and uploads. [Composed prompt checks](../../src/core/api/compose/m5-tools-refresh.test.ts#L72) substitute binary SDK responses.                                                               |

### 25 paths already returning outputs or frames on both legs

| Procedures                                                                                               | Complementary case                                                                                                                                                                                                                | Boundary                                                                                                                                                |
| -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mcp.testDraft`, `mcp.createServer`, `mcp.consent`, `mcp.setEnabled`                                     | [Electron](../../e2e/electron/mcp-management.electron.ts#L35) checks a confirmed one-shot connection, saves the server, grants consent and enables reviewed tools.                                                                | Local process. The shared draft cases cover preflight and stale confirmation.                                                                           |
| `mcp.listServers`, `mcp.getServer`, `mcp.listTools`, `mcp.removeServer`                                  | [Composed](../../src/core/api/compose/m5-server-edit.test.ts#L57) compares server summaries against the full tool list and removes the server.                                                                                    | Stdio fixture.                                                                                                                                          |
| `mcp.updateServer`, `mcp.stop`                                                                           | [Composed rename](../../src/core/api/compose/m5-s8-client.test.ts#L210) retains tool identity. [Stop](../../src/core/api/compose/m5-s8-client.test.ts#L198) checks child exit.                                                    | Supervised stdio fixture.                                                                                                                               |
| `mcp.scanImports`                                                                                        | [Composed scan](../../src/core/api/compose/m5-import-client.test.ts#L76) identifies source, scope, warnings and duplicates.                                                                                                       | Synthetic Claude, Codex and Cursor files.                                                                                                               |
| `mcp.listRuntimes`, `mcp.installRuntime`, `mcp.runtimeJob`, `mcp.removeRuntime`                          | [Composed](../../src/core/api/compose/m5-managed-runtime.test.ts#L125) checks download through completion, npm launch, removal and reinstall.                                                                                     | POSIX only, local Node wrapper, fixture npm and registry. The [headless Core job](../../test/contract/m5-servers.ts#L141) reports a failed uv download. |
| `integrations.list`, `integrations.connectMethods`                                                       | [Composed inventory](../../src/core/api/compose/m5-native-client.test.ts#L109) compares the GitHub summary to a shared fixture. [Method discovery](../../src/core/api/compose/m5-release.test.ts#L6) checks fallback order.       | Seeded accounts and substituted catalogue source.                                                                                                       |
| `integrations.get`, `integrations.listActivity`, `integrations.startConnect`, `integrations.connectFlow` | [Composed sign-in](../../src/core/api/compose/m5-notion-client.ts#L58) reaches completion. [Repeated connection](../../src/core/api/compose/m5-notion-client.test.ts#L7) checks one account and two activity records.             | Loopback peer. The [shared contract](../../test/contract/m5-accounts.ts#L20) streams an unavailable method.                                             |
| `integrations.setAgentAccess`, `integrations.setScopeEnabled`                                            | [Composed](../../src/core/api/compose/m5-native-client.test.ts#L136) configures agent read access and a write scope on two connected accounts.                                                                                    | Simulated GitHub transport.                                                                                                                             |
| `integrations.cancelConnect`, `integrations.disconnectAll`                                               | [Module cancellation](../../src/core/integrations/accounts/oauth.test.ts#L119) closes a pending child flow. [Bulk disconnect](../../src/core/integrations/accounts/removal.test.ts#L118) verifies account and host cleanup order. | Fixture OAuth and revocation ports. The shared cases cancel a finished flow and disconnect an empty integration.                                        |

### Later retests

[Work breakdown §5.3](m5-work-breakdown.md#53-later-producers-and-retests)
reserves the CLI, project roots, native connectors, forge operations and isolated
Postgres for M6. M7 adds actual intake adapters, automation and durable inbox
consumers. M10 covers the paired PWA and encrypted host transport, including lost
acknowledgements, sibling grants, offline retry and owed revocations. M11 covers
configured metadata, external network and real-account checks, stock Ubuntu
confinement and packaged runtime integrity.
