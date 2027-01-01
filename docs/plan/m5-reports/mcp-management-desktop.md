# M5 standalone server management on desktop

The Electron case in `e2e/electron/mcp-management.electron.ts` uses the existing
desktop scenario, the test build and a local SDK peer. RPC sets up the disposable
vault, skips onboarding, reads back the saved state and verifies a refused start.
The Integrations screen performs the remaining operations. No account or vendor
is required.

- L15 AC 43. The Secure Form clears the input. The peer records no start before
  confirmation. The one-time test starts one process and lists tools once.
  Saving leaves a disabled server awaiting its own consent.
- L15 AC 22. Approval of the configuration alone starts nothing. The preview
  starts one peer and lists tools once. Enabling retains the reviewed tool.
  The user can toggle it, stop the peer and read the final stderr line.
- L15 AC 4. Replacing the environment value preserves consent. On the next
  start the child recognizes the new generation. After reload an argument
  change requires consent again and the Core refuses a direct start.
- L28 I2. The peer writes only fixed event labels. The desktop fixture checks
  both generated markers after shutdown against renderer snapshots, RPC replies,
  database rows, logs and other files in its temporary profile tree.

On the projected checkout, `m5-fd-manage1` waited for a short stderr line while
the redactor still held the stream tail. Checking after Stop in `m5-fd-manage2`
passed on macOS arm64 with one worker, no tracing and no retries.
`m5-fd-manage-unit` passed 25 tests in six files with an eight-worker cap, Node
typechecking, scoped ESLint with a complexity limit of 10 and fixture syntax.

This covers the standalone stdio case. Account-backed sign-in, HTTP and the
remaining parts of the numbered criteria require separate evidence.

The same case passed in the arm64 Debian VM under Xvfb with the real Core,
one Electron worker and retries disabled.
