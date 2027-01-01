# MCP server names and owned tools

Use the same covered signing adapter for `createMcpLauncher` and `createMcpTools`
from `src/core/mcp`. The production launcher needs both fresh MAC verification
and the effective value with any vault restrictions applied. A launcher fixture
without a signer can edit an empty index only.

L15 §§4.1, 5.5 and 5.9 and L08 §2.1 require the old alias to disappear.
A consent-preserving edit moves the existing definition in the server writer,
then signs its new key. A collision, missing source, stale review, pending
restriction or invalid signature stops the move. On consent loss or server
disable, the review keeps disables and class raises without carrying class
exemptions into a later configuration. Removal releases the index even when
the vault is locked. Account-owned indexes keep their separate lifecycle.

The initial launcher and RPC failures are recorded in `m5-ns-red` and
`m5-ns-rpc-red`. The stale timeout, disable cycle and simulated vault overlay
failed in `m5-ns-delta-red` and `m5-ns-overlay-red`. The final local run
`m5-ns-final` passed 105 tests across launch, tools and the S8 client,
including real stdio SDK, RPC, locked restart, deletion and clean name reuse.
It passed Core type checking and scoped lint with complexity capped at 15.
Three conditional tests were skipped. Both local benchmarks ran separately
in the same log, with 20 tests passing. For 500 tools the inventory p95 was
3.12 ms and exact lookup p95 was 0.40 ms. The cached registry p95 was 0.10 ms.
These timings exclude full session assembly. The Windows-only launch test and
the full merged suite remain integration checks.
