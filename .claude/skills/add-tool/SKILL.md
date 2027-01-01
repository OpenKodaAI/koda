---
name: add-tool
description: Add a model-callable tool (native tool in the Core tool registry) per L08 - ToolSpec declaration, risk classes, timeouts, truncation, taint, view mapping and tests. Use when implementing a tool from the L08 §5.10 catalogue or a new tool another L-doc defines.
---

# Add a tool

Spec: `docs/spec/logic/L08-tools.md` (registry §5.1, pipeline §5.3, truncation §5.4, untrusted
output §5.5, timeouts §5.6, `Workspace` port §5.7, catalogue §5.10, UI mapping §9, criteria §10).
Risk classes: L00 §4.9. Guardrail decisions: L09.

## 0. Status of the code

There is **no `src/core/tools/` module yet**, and no guardrails (L09), engine (L06) or blob store
(L14) either. Before the first tool, the `tools` module itself must exist (use the
`add-core-module` skill): the `ToolSpec` type, the registry, the `tool_definitions` /
`tool_calls` tables (L08 §2, via the `db-migration` skill) and the §5.3 pipeline. Do not invent a
different registry shape: the shape is L08 §5.1. If a dependency (guardrails, blobs, `Workspace`)
is missing, take it as a port in `src/core/tools/ports.ts` and fake it in tests; report the gap.

## 1. Find the tool's row

- Native tools: the L08 §5.10 table fixes name, input, output, classes and notes. The owning
  L-doc (L11 memory, L12 skills, L14 artifacts, L17 tasks, L20 git, L23 computer …) defines its
  semantics.
- Names: snake_case verbs, `^[a-z][a-z0-9_]{0,63}$` (§5.1). MCP (`mcp__<server>__<tool>`, L15) and
  integration (`<key>__<tool>`, L16) tools are written to `tool_definitions` by those modules, not
  declared by hand.

## 2. Declare the `ToolSpec` (L08 §5.1)

- `input`: a Zod schema with the defaults and bounds of the §5.10 row (`z.strictObject`, `.max()`,
  `.default()`). Input is validated before execution (rule 5 of AGENTS.md); invalid →
  `tool.invalid_input`, the executor never runs.
- `classes`: from the §5.10 row. Italic classes are dynamic: use the function form and set
  `dynamic_classes`. A tool may never touch agent permissions, mode, grants, rules, egress or
  budgets (criterion 19).
- `taints`: true for third-party content (web, MCP, integrations, forge reads); per-call function
  where §5.5 says "when …".
- `timeout`: from the §5.6 group table (`defaultMs`, `maxMs`).
- `maxResultTokens` (default 8,000, range 1,000–32,000), `concurrency` (`parallel` only for
  `read`/`network`-only tools), `deferred`, `persistence` (memory/skill/routine/instructions
  writes, L09 §5.15), `acceptsSecretRefs` only for arguments that must carry `secret://` refs.
- `view`: `kind` and message keys (`labelKey`, `activityKey`) per §9.1. Model-facing description
  and result texts are fixed English; anything a person sees is a message key with strings in
  the renderer's `en.json` and `pt-BR.json`.
- `available(ctx)`: model capability, runtime, session kind, flags, host mode.
- `execute(input, ctx)`: honour `ctx` `AbortSignal`; file/shell/git tools go through the
  `Workspace` port (§5.7), never `node:fs`/`child_process` directly; child processes get the
  allow-listed environment (L03 §5.5); return a `ToolResult`, failures as catalogued `tool.*`
  codes. Never put secrets in output or logs.

Register it in the registry so it is upserted into `tool_definitions` at boot.

## 3. Errors

New `tool.*` codes go into `ERROR_CATALOGUE` (`src/contracts/errors.ts`, coordinator-owned): list
them in your report with retryability from the L-doc.

## 4. Tests (next to the tool, Vitest `node` project)

- The registry test enumerates registered tools against the §5.10 table (criterion 1): update it.
- Invalid input → `tool.invalid_input` and the executor spy is not called (criterion 2).
- The tool's own criteria from L08 §10 (e.g. 7–8 for file edits, 10–11 for shell, 14 for
  `render_block`) and from its owning L-doc.
- Over-limit output goes to a blob and is paged back by `read_tool_output` (criterion 4) once
  blobs exist.
- Use the fake clock (`testKernel()`), a temp directory as the workspace root, a fake
  `Workspace`/guardrails where the real ones do not exist, the deterministic fake model. No
  network.

## 5. Finish

`pnpm check`. If behaviour must differ from L08, update the doc in the same change and say why.
