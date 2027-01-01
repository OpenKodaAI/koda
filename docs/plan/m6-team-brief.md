# M6 team brief

Read the [work breakdown](m6-work-breakdown.md), [handoff](handoff.md) and
[planning decisions](../spec/logic/RECONCILIATION.md#m6-planning). Keep the
107 uncovered criteria and the earlier variant retests in separate ledgers.
Use the same approved commit for all work in one wave. Wave 1 starts at
the single documentation commit adding this brief, whose parent is
`bd098b44c62e426db50bb78835d180052906bee3c98c10b37b78429ae0ec31cd`.
The parent contains the complete API, storage, module and dependency freeze.
Later waves start from the recorded green integration revision for that wave.

## Boundaries

The coordinator owns the shared contracts, schemas, migrations, root router,
transport, central composition, build and dependency declarations, and evidence
index. Request changes before consuming a missing capability. No implementation
imports from the private path of another module. Prefer existing workspace,
clock, scheduler, environment, event, grant and guarded network ports. Export
only the public constructors, types and lifecycle operations required by the
next consumer.

The 0.7 contract adds 88 procedures (R3305). Keep the existing 358 production paths
and three test hooks. A path is advertised only when its service is connected.
Its procedure, projection, public errors, change topics and access policy form
one review unit. Never leak a durable command reply into an event. Use L01
command receipts, bounded streams with cancellation, and L03 secret forms.
No client may claim its own principal, issue itself a remote input grant or
use a tag to lower the approval required by the actual inputs.

The 449 declarations include 446 production paths and three test hooks.
Compare the [inventory](m6-work-breakdown.md#21-contract-inventory) with both
contract transports. Include local branch cleanup (R2383) and desktop approval
for a remote terminal restart (R2384).
Use [the storage decision](../adr/0135-code-runtime-storage.md) to identify
the owner and lifecycle of each row. Honor [the packaging decision](../adr/0136-terminal-and-adapter-dependencies.md)
when starting a child. Use temporary local repositories, accounts supplied by
test peers and isolated homes. Keep live services and personal profiles out of tests.

## Wave 1. Git and terminal foundations

Integrate Git, projects and PTYs in that order. Each owner supplies tests
and relevant L-doc and reconciliation changes with the implementation.
Coordinate changes to public ports first. Keep the parent
`core/code/index.ts`, general composition and CLI build inputs with the
coordinator. Use separate directories under `src/core`.

| Owner       | Files and boundary                                                                                                                                                                                                | Primary cases                                                                      |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Git         | `code/git/` exports `createProjectGit` for the frozen `ProjectGit`. Reuse and extend the knowledge Git command path and Git-specific child environment in `secrets` where needed.                                 | L20 1–3, 7, 22–25, 35, 41, 44–45, L03 25, L08 41–42, L28 11 and 23.                |
| Projects    | `code/projects/` exports `createProjects` with `service: ProjectService`, `access: ProjectAccess` and `close()`. Inject `ProjectGit`, terminal, forge and account operations.                                     | L20 4–6, 8–10, 19, 21, 25–28, 32, 39–40 and 42–43. Provide the L06 21–22 Git path. |
| Terminal    | `terminals/` exports `createTerminals` returning `TerminalSessions`. Own the PTY part of `workspace/`, `host/pty-entry.ts`, host bridge handling, main process supervisor and `api/compose/streaming-spawner.ts`. | L20 17–18, 32–33 and 38, L27 B24. Include the Node and Electron host paths.        |
| Integration | Inject the above ports through public exports, attach the host entry to the bundler, organize tool and session work, and run the real composition path.                                                           | L20 1, 8, 19–20, 29, L08 23 and 29, L06 21–22, 25 and 53.                          |

Overlapping cases require both halves in the same test path at integration.
See the [later producers](m6-work-breakdown.md#53-later-producers-and-retests)
for the actual SSH, task and search boundaries. A peer fixture alone cannot
close a real-host criterion. Record environment omissions explicitly.

- Git owns the command builder and program-key registry in Code. Use the
  [verification results](../research/git/verification.md) and independent
  fixture under `test/fixtures/git-config/`. Test hardened calls on actual
  repositories of both formats. Reuse the knowledge reader's protections. Keep
  the private reader free of project hooks, checkout filters and project grants.
  Inspect effective destinations and the whole configuration before dispatch.
  Check trust and signed authority again before invoking account operations.
- Projects own registration and trust, worktrees, setup and archive lifecycle,
  watchers, source control, notes, Git profiles and checkpoints. Keep the
  user index and HEAD unchanged during a checkpoint. State writes, signed
  grants and the feed commit together. Do not hold the database writer during
  verification, file access, process execution or approval. Keep the worktree
  writer reservation through restore. Keep the per-index lock separate.
- Terminals own the dedicated host, supervision and Workspace PTY transport,
  replay, stream pressure, session metadata and port samples. Use the
  [native probe](../research/runtimes/pty.md) as a baseline. Verify the
  product path in a real Electron process, a headless Core and Linux Xvfb.
  No terminal bytes enter the change feed. The sign-in command and its
  environment are internal. An installer prefill never presses Enter.

## Wave 2. Runtime selection and mediation

Keep protocol implementations under `runtimes/` and detection data in
`resources/runtimes.json`. Keep MCP-managed distributions separate. Register
the runtime in the engine through composition. Provider credentials, consent
and the permission bridge use their existing modules. The coordinator owns
changes to public DTOs, durable session projections and service activation.

Use the [protocol observations](../research/runtimes/verification.md). A
successful handshake does not establish account entitlement. Test the
production selection path before the native model call. Preserve the native
control with all flags off. Distinguish the two ACP activations and credential
selection for a shared model slug. Confirm the requested policy every time a
process starts or resumes, with no dispatch after drift. Bound the lifecycle
of a waiting permission and settle it exactly once on interruption or exit.

Use one matrix resolver for disclosure, first launch, session views, switches,
policy and revocation. Record the actual runtime for each session and agent.
Test expired and partial grants, revocation with the vault locked, target
changes, restart, idle eviction, missing usage and a separate external-run
consent. Never borrow the last run's permissions. Exercise the runtime bridge
against the actual tool registry and current signed access before dispatch.

## Wave 3. Forge and account integrations

Keep forge code in `forge/` and direct native operations in `integrations/`.
The tool registry uses the public Code and account ports. Exercise each
operation through the production registry and the signed access resolver.

Bind every operation to the reviewed account and origin. Reuse the M5 request
guard and keep transport-specific pagination, polling and redirects explicit.
Reconcile unknown writes without repeating them. Verify the latest head,
select only requested review notes and distinguish a queued merge from a
confirmed merge. Exercise GitHub, GitLab, Bitbucket and enterprise targets
with offline peers. Capture all real-account gaps. Never write to a real
repository from a test.

Implement the M6 native methods through the account path, granting only
verified operations. For PostgreSQL, run the actual parser before approval
and verify the destination again at connection. Use the extended protocol,
a bounded cursor and a read-only server transaction for queries. Require
the signed scope before executing writes. Prove refusal with server logs
from a disposable instance and verify TLS and cleanup. Keep SQL and connection
strings out of logs.

## Wave 4. Integration and client behavior

Exercise approval, queue, context, run state, usage, checkpoint, rollback,
handoff, skill and artifact effects in production composition. Compare the
two transports using the validating client. Test frames, expected refusals,
successful calls and missing handlers separately. Confirm that the capability
list of the production bundle excludes the test hooks.

Keep working controls, keyboard navigation, light and dark themes, translations
and unavailable states. Replace simulated results in the desktop build with
observations. Cover the Code stores (L30 rows 14, 15, 29), direct service
reads, subscription onboarding, CLI disclosure and acknowledgement, session
guarantees and worktree scope. Keep fixtures and timers used only for
simulations behind the mock transport.

## Evidence

Use the shared queue for one heavy command at a time. Limit local tests to four
workers, including retries and isolated guests. Keep stricter suite limits and
run real contracts, Electron and performance measurements with one worker.
Preserve full coverage and remote CI settings. Keep egress blocked.
Test both the positive case and the closest failure before handing off a
slice. Include impacted specification text and decisions with each change.
Report exact revisions, command status, pass and skip counts, actual platform,
fixture limits, unverified outcomes, required follow-ups and any residual risk.
Integrate one checked tree at a time. Follow §5 of the work breakdown for
review, platform evidence and the exit gate.
