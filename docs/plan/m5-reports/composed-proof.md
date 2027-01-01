# M5 composed MCP proofs

The desktop Core handles each request through the in-process client. The internal read uses the
same MCP port as knowledge retrieval. These tests add evidence for existing behavior.

- [L15 AC 19](../../../src/core/api/compose/m5-import-client.test.ts)
  Six Claude, Codex and Cursor files supply seven selected entries, including the project nested
  in Claude's user file. Scanning identifies shell, shim, unpinned, private and duplicate
  entries. The seven imported servers remain disabled pending consent. The original bytes match
  after applying and scanning again.
- [L15 AC 26](../../../src/core/api/compose/m5-managed-runtime.test.ts)
  With an empty PATH, both package preparation and starting a previously approved server without
  Node return `mcp.runtime_missing` with the managed offer. Neither attempt spawns a child or
  downloads a runtime. Installation streams download, verification, unpack and version checks.
  After removal and reinstallation, the SDK peer starts with the managed executable and package
  entry point. The test checks every spawn for the absence of `ELECTRON_RUN_AS_NODE`.
- [L15 AC 40](../../../src/core/api/compose/m5-elicitation-no-run.test.ts)
  The stdio peer receives `cancel` during discovery for both preview and confirmed draft. The
  HTTP peer receives it during an internal read. All three callers see `mcp.elicitation_expired`
  without advancing the clock. Only persisted servers have an expired audit row.
- [L15 AC 43, kill switch](../../../src/core/api/compose/m5-kill-switch.test.ts)
  One managed HTTP server and two supervised stdio servers move from running to stopped. Both
  child processes exit. Releasing the switch leaves all three stopped until an explicit start.
- [L16 AC 34](../../../src/core/api/compose/m5-slack-preview.test.ts)
  Two approved sends reach an SDK Slack peer in one session. The first omits both preview
  fields. After the first result taints the session, the next send carries `unfurl_links: false`
  and `unfurl_media: false`.

## Scope and validation

The project list comes from an isolated fixture. The POSIX runtime fixture supplies a pinned
archive over loopback, synthetic registry metadata and a local npm stand-in. Its executable
delegates to the test runner's Node binary. The fixture handles only the version check and
package helpers separately. The composed platform supervises the SDK peer. No live vendor,
registry or release binary is involved.

On macOS with Node 24, the Node Vitest project passed all 70 tests in 15 files with up to
eight workers, including seven new cases and the existing elicitation and restart clients.
Core type checking passed. The full repository and platform gates run separately.
