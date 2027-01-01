# M5 tool regressions

## Composition

The existing Core factories remain the entry points. `buildConnections` uses
`createMcpTools` from `core/mcp` for signed inventory updates and prompt reads.
`buildRunner` uses `createCallApprovals` from `core/engine` to pass a single-use
Retry grant to the pipeline built by `createToolsModule` from `core/tools`.
`createGuardrailsPolicy` from `core/guardrails` supplies the live decision.
Only its dispatch recheck excludes the current step's reply reservation.
The grant and recheck marker stay inside Core.

## Reproduction and verification

- `m5-r1-tool-red2` reached all five original failure assertions on the review base.
  R2160 preserves restrictions when a standalone tool leaves the index.
  R2161 and R2162 bind Retry to the original destination and honour one fresh
  approval unless current policy denies it. R2163 checks decoded prompt data.
  R2164 covers both reply quota boundaries.
- `m5-r1-tool-red5` reproduced R2161 and R2162 with two GitHub accounts.
  `m5-r1-tool-green2` passed 347 tests with the Linux orphan case skipped on macOS.
- Separately, the GitHub Retry fixture exposed R2169. `m5-r1-tool-label-red`
  reproduced rejection of a valid title after JSON Schema conversion.
  The test checks control characters, length and the exact outbound title.
- `m5-r1-tool-final` covers the composed regressions, native adapters, MCP
  inventory, pipeline, approval, recovery and guardrail suites, plus scoped
  formatting, lint and Core types.

The fixtures use synthetic accounts, local providers, controlled SDK replies
and an injected native transport. Live vendor behaviour and Linux orphan
cleanup remain outside these local results.
