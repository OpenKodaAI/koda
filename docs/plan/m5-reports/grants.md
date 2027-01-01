# M5 agent grants and skill availability

## Composition

Build the integration policy with the same covered signing service as
agent edits and budget copies. Pass `grants: policy.agentGrants` to
`buildAgents` and `required: requiredIntegrations(policy)` to
`buildLibraries`. Import the latter helper from `./compose/m5-grants`
in `src/core/api/compose.ts`. Both inputs can be absent during early
startup. Without policy, no integration satisfies a skill requirement.
The transfer service already uses the agent service's grant port.

## Evidence

The desktop fixture supplies these inputs at the two factory boundaries.
It exercises the in-process RPC client, migrated SQLite database, vault,
budget and skill owners, a synthetic account and a loopback model. It
does not establish that production startup supplies the two inputs.

- L10 AC 4, 6, 23, 24, 30, L09 AC 43 and L16 AC 8, 22 cover stale edits,
  device widening, joint permission edits, rollback of a failed budget
  copy, account membership, locked duplication and verification on reboot.
- L10 AC 9 interrupts deletion before the tombstone, restarts the Core and
  checks the cascade and feed. AC 19 and 20 check a package with a write
  request, broad permissions and a source budget before and after reboot.
- L12 AC 3 and 4 check skill usage, the next run's prompt, account expiry,
  another connected account, vault lock, tampering and revocation while
  `load_skill` awaits approval. Search and file reads exercise the live
  library directly. The approval cannot release the revoked instructions.

`m5-gr-red1` reproduced missing deletion notifications and false skill
unavailability. `m5-gr-joint1` passed 256 tests and Core type checking.
Lint rejected a shared fake import outside a test file. Moving the server
startup to each test suite resolved the issue. `m5-gr-joint2` passed 256
tests in 36 files with a limit of eight workers, Core type checking and
lint with no complexity warnings above 12. The optional skills benchmark
was skipped.

## Remaining checks

Check production startup without fixture injection and the next model
step's dynamic tool registry separately. No vendor, physical device,
remote host, packaged app or performance benchmark was exercised here.
