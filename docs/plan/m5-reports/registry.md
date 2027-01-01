# Live tool registry and dispatch

## Composition

Use the `DynamicToolSource`, `DynamicToolContext`, `DynamicToolDefinition` and
`DynamicToolTarget` types exported by `src/core/tools/index.ts`. Pass one source
as `dynamic` to `createTools` in `src/core/api/compose/tools.ts`. The factory
passes it to both the registry and the pipeline. Missing sources expose no
dynamic definitions.

- `list` and `lookup` project approved definitions, wrapped descriptions and
  eligible account selectors for the supplied scope. Omit context for local
  settings. `visible` supplies current classes even for search. A session may
  have no run. Discovery and `target` must stay synchronous and lease-free.
- `target` resolves the original arguments to an account, server and configuration
  hash. A native integration can use a null server ID. Denied account selection
  raises `guardrail.denied`. The guardrails adapter resolves its own current
  integration facts. Neither layer authorizes calls from the search index.
- `execute` owns transport, acquisition, release and signal handling. Check
  authority again after asynchronous acquisition. Return text, optional
  `isError` and optional app blocks. The runner must forward outcome blocks
  separately from the model result.
- The context adapter consumes `registry.contextFor` directly, including costs
  for unloaded definitions. Subsequent steps refresh tool sections while
  preserving the original system and skill index. Each use still depends on
  the current grant.

## Evidence and scope

Regression runs `m5-reg-red1` through `m5-reg-red4` exercised the original
gaps. `m5-reg-dispatch1` passed 115 tests. `m5-reg-joint1` caught a missing
denial audit, clipped envelope and private test imports. The next regression
run, `m5-reg-joint2`, reproduced a stale override when transport defaults
changed during signing. The final `m5-reg-joint3` run passed 502 tests in 42
files at eight workers, Core type checking and strict lint. Its separate
complexity check at 15 flagged four existing functions, `assemble` (22),
`conclude` (22), `prepareCall` (21) and `setOverride` (18).

These isolated tests use a migrated database, scripted source and local
transport doubles. Live transport, host restrictions, full application
composition, renderer delivery and end-to-end verification require integration
evidence. CLI and computer-host implementations remain in M6 and M10.
