# M5 MCP supervision follow-up

Continue importing `createMcpLauncher` and `createMcpDialer` from `src/core/mcp`.
The launcher preserves the SDK close callback for request cancellation and
discovery. It reserves each server through cleanup, shares the stop promise and
waits for the previous child to exit before a retry can spawn. Runtime selection
tracks only granted managed leases, so removal does not wait for queued
acquisitions or stop a system interpreter. No composition or contract change
is required.

## L15 AC 6 and AC 34 evidence

Against 39e2de7b, `m5-r1-sup-red1` reproduced overlapping explicit and idle
stops, premature shutdown, missing OS spawn backoff, a running managed child
after removal and a persistent refusal after a failed database write.
`m5-r1-sup-red2` closed the actual SDK transport of a desktop RPC fixture and
observed a running status with a disconnected child. `m5-r1-sup-red4` also
reproduced removal without cancelling an active draft.

`m5-r1-sup-green1` exposed a retry scheduled too late.
`m5-r1-sup-turn` exposed a retry racing cleanup in one clock turn.
`m5-r1-sup-green3` passed 143 tests across 30 files, Core TypeScript and scoped
ESLint with complexity at most 12. Three tests were skipped on macOS, the
Windows batch case and two optional performance probes. The desktop test uses
a local SDK child. Runtime publication uses a fixture archive and a temporary
SQLite trigger. No live vendor, Windows runner or full integration gate was
verified in this scope.
