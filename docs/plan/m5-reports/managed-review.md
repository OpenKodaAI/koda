# Account-owned MCP review

## Composition

R1540 uses the existing `useMcpServers` and `useIntegrationViews` exports from
`@/services/integrations`. Keep `AddMcpServerDialog` mounted on Integrations.
Its direct link resolves details by id. The integration link waits for all inventory
pages and selects account ids from that integration. `ServerReview` in
`components/mcp/ServerReview` checks ownership again before showing `McpTools`.
The agent editor and server row use the same entry point. No new public export,
factory, contract or database change is required.

The existing focused drawer owns membership and disconnect. Reconnect keeps
the exact account id. A changed authentication method offers a separate, fresh
draft. The Core at `c9a4d77a` refuses managed preview and activation. Standalone
servers retain the existing preview, consent, sign-in, editing and removal flow.
A missing consent makes managed tools read-only. Auth attention still allows
review of stored definitions and shows provider status separately.

## Evidence and limits

- `m5-mg-red1` reproduced nine failures in twelve checks, including lost account
  identity and incorrect review actions. `m5-mg-probe1` caught two additional
  activation failures and a type import lint error.
- `m5-mg-probe2` passed 114 web tests across 20 files with an eight-worker limit,
  web and Node type checks and targeted ESLint with complexity capped at 15.
  The focused tests cover renderer behavior for L15 AC 5, 11 and 22, L16 AC 4,
  16 and 17 and L30 AC 20, including a stale owner, a missing capability, a
  failed page, changed and pending tools, denial and refreshed decisions.
- `m5-mg-browser1` passed four of five cases including both new inbox links.
  The existing preview assertion matched both a name and its description.
  `m5-mg-browser2` passed all five Playwright cases with two workers on the
  validation baseline including the name-specific checks from `e9609821`.
  Those checks are already integrated separately. This change adds only
  the two new inbox cases.

The web mock seeds standalone servers only. Two-account coverage uses controlled
renderer queries. Desktop restart, real attach, vendor credentials, the full
suite and platform CI remain separate integration checks.
