# M5 renderer integration handoff

## Composition

- R1140 and R1141 cover L30 row 17. Import `useIntegrationViews`, `useGitIntegrations` and
  `useMcpServers` from `@/services/integrations`. The page uses the query cache. Zustand
  retains dialog state, drawer focus, connect mode, active host flow, MCP prefill and log selection.
- Git profiles resolve web fixture IDs only in their display adapter. Commands and
  knowledge browsing keep the Core account ID. Agent membership maps back to Core IDs.
  The drawer and profile avatars use the same blob resolver.
- The store branch compiles with the original MCP dialog. On composition with the
  MCP administration branch, remove the compatibility methods in `store.ts` and replace
  the local `ClientRegistration` in `ConnectionProgress.tsx` with the named
  `McpAuthClient` from `./mcp/McpAuthClient`. Keep the supplied OAuth flow ID.
  The coordinator owns the import review entry in onboarding.
- The host panel uses attached grants and optional `owedHostGrants` on details.
  Non-expiring credentials require a server challenge before the host opt-in.
  The M6 Postgres TLS option and M7 webhook count await their producers.
  Webhooks opens the existing new-automation editor.

## Evidence

- The R1140 test initially failed against the missing adapter in `m5-store-reads-red`.
  `m5-store-reads-green` passed 373 web tests in 68 files, web type checking and
  targeted ESLint with eight workers. The legacy hook count moved from 50 to 44.
- `m5-store-auth-red` caught Core state in the original UI store. The first UI
  probe caught a JSX syntax error. The second caught an incorrect serialized
  error field, imports across layer boundaries and a missing tooltip provider.
- Verify `e2e/integrations.spec.ts` and the Git profile case in `e2e/flows.spec.ts`
  on the composed web mock. This branch alone lacks the M5 mock handlers.
  The full integration check, real attach, restart, packaged desktop behavior,
  platform matrix and live vendor flows remain outside this branch's evidence.
- After those corrections, `m5-store-ui-probe3` passed 67 web tests in 15 files
  at eight workers and both the web and Node TypeScript configurations.
  Targeted ESLint reported zero errors. A diagnostic complexity threshold of 14
  flagged three functions, `ConnectionDialog` and `ConnectionFields` at 16 and
  `MethodForm` at 15. These are independent runs with overlapping suites.
