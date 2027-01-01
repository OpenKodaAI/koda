# M5 MCP management in the renderer

Decisions R1100–R1104 in L15 §9 cover the editor, server review and actions,
OAuth, discovery, imports and runtime management. The renderer uses the existing
L30 services. No factory, migration, dependency or RPC change is needed here.

## Composition

- Keep `AddMcpServerDialog`, `McpServerRow` and `McpLogDialog` mounted by
  Integrations as before. The Add dialog also handles `?mcp=<server id>`.
  Rows expect the real id and the inventory mapper’s enabled, starting,
  attention and errorRef fields. The inventory owner handles paging and feed
  refresh. Remove the unused local reducers when integrating the store.
- The integrations feature can export the named components `McpImportReview`
  and `McpRuntimes` from `components/mcp/McpImportReview` and
  `components/mcp/McpRuntimes`. Both take no props. Mount the former in
  onboarding and the latter in Settings. Neither initiates a scan or install
  on mount. Both are also reachable in Add.
- `components/mcp/McpAuthClient` exports `McpAuthClient` with a string
  `flowId` for a needs-client step. Supply the MCP flow id, including when
  an integrations flow requests it. The optional client secret uses a secure
  form targeted at that id. Dismissal cancels an active standalone flow.
- Preserve the detailed cache entry for `mcp.getServer` on summary writes.
  On reconnect only logs accept an after cursor. Auth and runtime jobs need
  current state replay. These shared data-layer changes belong to integration.

## Evidence and boundaries

- `m5mui-red1` reproduced two missing draft conversions. `m5mui-probe1`
  exposed translation setup and input/output type mismatches.
  `m5mui-probe2` passed 19 renderer cases in seven files and flagged two
  complexity and two event error field issues corrected before the next run.
- `m5mui-integration1` passed 63 tests in twelve files, including the MCP
  cases. TypeScript for web and Node, ESLint with complexity capped at 15
  and Prettier passed. Vitest reported an eight-worker maximum. The tests exercise English
  and Brazilian Portuguese UI with local service substitutes. They cover the
  renderer side of L15 AC 1, 4, 5, 11, 19, 20, 22, 26, 27, 31, 34–37, 41
  and 43. They do not establish Core security or OS behavior.
- Run `e2e/mcp-management.spec.ts` after both the mock and inventory changes
  land. Its keyboard and reduced-motion path covers draft confirmation,
  creation, review, enable and log display. It cannot run against the team
  baseline with absent MCP handlers. Production attach, Electron reload and
  reconnect, the global check, and OS sandbox verification remain central.
- Project scope accepts the repository id until the project picker is
  available. Consent shows the supplied summary. The frozen contract exposes
  no locked dependency count or separate flag for a missing secret argument.
