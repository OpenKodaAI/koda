# M5 frame and elicitation evidence

## Composition

Import `createMcpFrames`, `McpFrameDeps` and `AppInput` from `core/mcp/frames`.
Build one instance per Core. Bind `elicit` to the dialer with the live call's run,
session and failure callback. The `wait` port posts a waiting_input block and the
server event, then resolves. Its abort signal releases the wait. Only an accepted
URL response calls `open`. The service never records answer values.

Append the blocks from `enrich` after the sanitized tool result. Supply the
producing step ID as toolCallId. Use `mcpResource` as the artifact frame resolver
and `canRead` for `BlobVisibility.mcpApp`. Bind `check` to current session and
reviewed server policy. Delegate `invoke` to the tainted agent approval path.
Wire `appToolCall` and `respondElicitation` as sensitive commands. Call
`invalidate(serverId)` on disconnect and review changes, and `close()` before
the database closes.

## Local verification

- `m5-fr-csp` and `m5-fr-domain` cover the bootstrap and contract additions.
- `m5-frames-core1` passed 36 cases, Core typechecking and scoped lint.
  The SDK tool and resource fixture used the actual dialer with in-memory
  request delivery. Blob tests used temporary storage and SQLite.
- `m5-frames-web1` passed 245 renderer tests, web typechecking and scoped lint.
- `m5-frames-e2e1` passed one read-only device interceptor test, Node typechecking,
  scoped lint, one Chromium paired-frame test and one Electron gesture test.
  Vitest reported a cap of eight. Each browser scenario used one worker.
- `m5-frames-review1` passed 75 unit and integration tests but identified a changed
  command ranking, two complex methods and an unreliable Electron click check.
  `m5-frames-review2` confirmed the shared command helper, complexity reductions
  and 56 focused tests. `m5-frames-type2` passed all three TypeScript projects and
  the paired Chromium case.
- `m5-frames-click3` passed four isolated repetitions. In `m5-frames-framefile3`
  the target was inactive before the click in one of six tests. Waiting for
  the onboarding layout and emulating focus on the test target resolved that
  failure in `m5-frames-focus4`. Node typechecking, lint and all nine Electron
  cases passed across three full repetitions with retries disabled.

## Remaining integration evidence

L15 AC 16, 17, 18, 38 and 40 have focused tests. The wait, approval and dispatch
ports still need production composition evidence. Electron used the existing
isolated test resource and Chromium used the actual srcdoc component with a
fixture reader and tool callback. Neither exercises a live paired transport or
a complete producing-tool-to-approval journey. The shared locale keys, real
MCP facade and full CI matrix are integration work.
