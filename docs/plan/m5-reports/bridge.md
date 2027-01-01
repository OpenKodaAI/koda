# M5 engine bridge

## Composition

Import `createM5Bridge` from `src/core/api/compose/m5-bridge.ts`. Pass the kernel and
`{ engineRuns, m3, runner, dynamic, checkServer, resolveTool }` after constructing
the runner and before boot recovery. Use the same dynamic source as the tool
pipeline. Bind the returned `check`, `checkFrame`, `wait` and `invoke` to
`createMcpFrames`. During shutdown, start `bridge.close()` before closing the
frames, then await its drain before closing the database.

The server check receives the server ID, current configuration hash, lead agent ID,
session ID and caller. The tool resolver maps the frame request to the exposed
name, validated arguments and account ID. Keep the producing account fixed. Block
recursive app rendering and elicitation for an action with `call.app`.

## Evidence

- `m5-br-red1`, `m5-br-red2` and `m5-br-red3` recorded the missing projection,
  authorization regressions and absent production bridge.
- `m5-br-green2` exposed a session-scope mismatch. `m5-br-green3` passed the 37
  focused tests and Core type check. The fixture import lint failure was corrected
  by starting the fake HTTP provider in the test file.
- `m5-br-broad1` passed Core type checking and strict lint. Its pause test found
  a queued dispatch that required a fake-clock tick. The complexity probe flagged
  five existing approval and pipeline functions above 15. No bridge function
  exceeded 15.
- `m5-br-broad2` passed Core type checking, strict lint and 840 tests with eight
  workers. The Linux-only Bash grammar test was skipped on macOS. The run covered
  engine, guardrails, MCP frames, tool pipeline, runner and history, including the
  explicit pause and resume case.

The composed tests run the actual SQLite engine, registry, tool pipeline,
approvals and frame service with a fake provider, in-memory MCP resource and
injected generic or managed definitions. They do not exercise live credentials,
the final server resolver, Electron or paired-device rendering. Complete those
integration checks in the combined tree.
