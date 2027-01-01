# M5 scoped ownership and account lifetime

## Composition

Use `createMcpLauncher` from `src/core/mcp` and pass its `removeAgentServers`
through `buildConnections` to the owners of `createAgents` from
`src/core/agents`. The same callback runs on deletion and recovery. Server
launch and edit paths check the owner independently of cleanup (ADR 0130).

Use `createIntegrationAccounts` and `createNativeConnectors` from
`src/core/integrations`. REST knowledge uses the account manager’s
`activeSignal` across each traversal. The native identity adapter supplies
optional avatar metadata to the existing allow-list. The account manager
retains repository SSO denial through automatic probes. A sanitized account
remains expired until reconnect.

## Verification

The original revision `39e2de7b` failed five account assertions in
`m5-r1-data-red1` and five agent cases in `m5-r1-data-red3`. The latter
uses a valid absent agent ID and a supervised SDK process. The earlier
`m5-r1-data-red2` used a malformed ID for the missing-owner case.

`m5-r1-data-health1` passed 166 tests with one optional benchmark skipped.
`m5-r1-data-prove1` passed 110 tests with one Windows-only case skipped.
These runs overlap. Coverage includes the SDK process, locked recovery,
a failed cleanup and retry, a delayed scope change, connection sanitation,
a repository-specific SSO challenge, both avatar caches and a late Notion
page. Network responses and the media service were simulated. No live
vendor, remote host or Windows result is implied.

The separate complexity check in `m5-r1-data-prove1` flagged four existing
functions over 12. `m5-r1-data-final` compares those warnings against
`39e2de7b` and runs formatting, lint, Core types and the combined test scope.
