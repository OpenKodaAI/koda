# MCP launch verification

## Composition

Import `createMcpLauncher`, `McpLauncherDeps` and `LaunchManager` from
`src/core/mcp/launch`. Build a dedicated supervised spawner for MCP, including
its generated Windows argument slots. Supply the workspace DB, feed, events,
vault, forms, redactor, private lock blobs, home and project paths, clock,
random source, runtime target and preference, sandbox and egress listener.
Use the guarded connection transport for registry and runtime requests.

The dialer receives a supervised stdio child or a Core-only HTTP endpoint with
resolved headers. Wire `onReady` to enabled-server indexing, `listDraftTools`
to the no-run preview path, and `onInvalidate` to preview invalidation.
The authorization adapter supplies headers and revocation. Keep
`oauthServer` and `confirmOAuthOrigin` internal to Core. The former can return
a secret URL. Retain the private lock in the transaction that writes its
server row. Close launch sessions before disposing of the DB and vault.

## Evidence

Local queue tags use the prefix `m5-launch-`. Initial failing checks and
subsequent passing checks were `review-red` and `review-2`, `runtime-red`
and `runtime-2`, `packages-red` and `packages-1`, `record-red` and `record-3`,
and `life-red` and `life-2`. The `hardening-red` run reproduced seven
failures across revocation, remote review, draft shutdown, imports, registry
metadata and package reuse. The `hardening-1` run passed all 31 applicable
cases, ESLint and core TypeScript checks. The `hardening-2` run found an inferred
union missing the optional lock reference after simplifying two functions.
The final `hardening-3` run checks the explicit pin type and complexity cap of 15.

## Limits

The macOS run exercises the process supervisor, Seatbelt, SQLite migrations,
vault, local archives and offline package-manager fixtures. The dialer,
remote host and registry are test doubles. Native Windows batch execution,
Linux bubblewrap, vendor downloads, live registry and container engines,
M10 host streaming and remote-core bundles require separate verification.
The installation cache is scoped to a launcher lifetime. A later process
reinstalls from the stored lock. The integration suite owns SDK handshake,
OAuth transport, tool activation and UI coverage.
