# Frame approval replay

Use the existing `createM5Bridge` from `src/core/api/compose/m5-bridge.ts` with the
runner's shared pipeline. Each gesture uses a fresh step. The pipeline keeps
the step's replay binding during its own approval wait, checks the step and
approval together, and releases the stored copy before dispatch. Startup
recovery has no live gestures. No new composition or schema is required.

## Evidence for L15 AC 17 and L08 AC 18, 22

- `m5-rr-red1` reproduced `mcp.tool_changed` when a second completed run's frame
  requested approval before the first answer. Seven regressions failed,
  covering the composed case, both storage paths and abandoned binding cleanup.
- `m5-rr-red2` passed those cases and exposed a late answer executing a cancelled
  step in the pipeline harness. The fixture changed the step status directly.
  The pipeline now rejects that answer without changing the terminal row.
- `m5-rr-broad1` passed 234 tests across 16 files, strict lint with a complexity
  ceiling of 15 and scoped formatting. The spec check caught a stale L08 evidence
  location. The referenced platform evidence is unchanged.
- `m5-rr-final1` passed the Core type check, documentation formatting and
  the spec coverage check after the reference was updated.

The integration test uses two real runs, SQLite, the frame bridge, the tool
pipeline and client approval answers. It injects dynamic definitions, an MCP
resource and a loopback fake provider. The boot test exercises the pipeline's
recovery sweep in process. These tests do not cover a full process restart,
a live vendor, desktop rendering or a paired device.
