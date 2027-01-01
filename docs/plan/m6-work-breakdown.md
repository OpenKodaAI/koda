# M6 — Code and CLI runtimes

Planning baseline `60df5345`. See the [handoff](handoff.md) for the inherited M3–M5 work.
[L05](../spec/logic/L05-agent-runtimes.md) and [L20](../spec/logic/L20-code.md) own
the detailed behavior. Apply the [planning decisions](../spec/logic/RECONCILIATION.md#m6-planning)
to the affected chapters with the corresponding changes. All exit checks are open.

## 1. Baseline and risk

| Measure      | M5 evidence                                                                                                                                                     | M6 target                                                                                                                     |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Contract     | [0.6.0](m5-contract-evidence.md) has 358 production paths plus three test hooks. Both transports returned data on 302, only the mock on 33 and both refused 23. | Freeze 0.7.0 additively. Count registered, implemented, validated successes, typed refusals and unavailable paths separately. |
| Renderer     | [24/32](m5-reports/renderer-coverage.md) including 14 UI or device rows, 43 active legacy hooks and 55 service calls including three routed to Core.            | Migrate rows 14, 15 and 29 for 27/32. Count direct reads as well as hooks.                                                    |
| Coverage     | [704/1,360](m5-acceptance-evidence.md#primary-assignments-after-m5) identifiers named, two manual, 654 assigned, no accepted deferrals.                         | Cover the 107 in §3.1. With a fixed denominator and no other changes this would reach 811 and leave 547 assigned.             |
| Verification | Nine M6 reference lines.                                                                                                                                        | Resolve each against reproducible evidence and record vendor and platform limits separately.                                  |

**High risk.** Repository configuration can launch programs, a CLI can act outside
the Core, terminals cross process boundaries and a forge mutation may succeed before
the response is lost. A wrong credential, stale trust decision or repeated write can
affect another account or a user's checkout. Bind authority to the resolved target,
operation and current state. Keep execution in Workspace, policy in L09, account
choice in L16, credentials in L03 and run ownership in L06. Keep native sessions,
knowledge ingestion and MCP isolation working with every Labs flag off.

## 2. Coordinator freeze before wave 1

### 2.1 Contract inventory

Use L05 §3.3, L04 §3 and L20 §§3.1–3.5 for bounded inputs, results, principals and
errors. Version 0.7.0 adds 88 procedures to the 358 production paths in 0.6.0.
The [access tests](../../src/contracts/rpc/code.test.ts) cover all 23 queries,
62 commands and three streams. The 74 Code paths include the two commands
added after the initial freeze. Branch cleanup is local only (R2383).
Each remote restart needs desktop approval (R2384). See R3305.
`code.cloneOnHost` belongs to M10. Issue assignment depends on M7 (§3.5).

| Group            | Queries                                                                                                              | Commands                                                                                                                                                                                                                                                             | Streams             |
| ---------------- | -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| providers        | subscriptionOptions                                                                                                  | —                                                                                                                                                                                                                                                                    | —                   |
| runtimes         | list, capabilities                                                                                                   | detect, setPath, setFlag, addLogin, signIn, openInstaller, probe, acknowledgeFullAccess, revokeFullAccess, addAcpAgent, trustAcpAgent                                                                                                                                | —                   |
| code · projects  | listHosts, listRepos, getRepo, sourceControl, diff, log, stashList, listNotes                                        | addProject, trustProject, confirmGitConfig, removeProject, updateProject, createWorktree, removeWorktree, approveScripts, runWorktreeScript, fetch, stage, unstage, discard, commit, stash, stashPop, push, openInEditor, addNote, deleteNote, sendNotes             | —                   |
| code · profiles  | listGitProfiles                                                                                                      | createGitProfile, updateGitProfile, setDefaultGitProfile, removeGitProfile, restoreGitProfiles                                                                                                                                                                       | —                   |
| code · forge     | listPulls, getPull, pullFiles, pullDiff, pullTimeline, listIssues, getIssue, listPipelines, getPipeline, forgeStatus | createPull, updatePull, submitReview, addReviewComment, replyThread, resolveThread, sendCommentsToAgent, requestReview, merge, deleteMergedBranch, setAutoMerge, rerunChecks, cancelPipeline, dispatchWorkflow, fixChecks, explainFailure, assignIssue, refreshForge | jobLog, explanation |
| code · terminals | listTerminals                                                                                                        | createTerminal, writeTerminal, resizeTerminal, renameTerminal, killTerminal, restartTerminal, closeTerminal                                                                                                                                                          | attachTerminal      |

- Freeze schemas, stable IDs, error parameters, procedure metadata, sensitive fields,
  router stubs using `notImplemented(path)`, capabilities and change topics together.
  Use strict Zod at boundaries, typed command receipts, cancellation and stream
  resume cursors. Derive actor and client from the channel. Test every L/R/A/D
  row, including mixed `updateProject` inputs, live versus exited `closeTerminal`,
  desktop-only remote terminal confirmation and connection-changing switches.
- Extend `conversations.create` and views for a coding session with `worktreeId`,
  fork, switch and rewind. Preserve existing view consumers while introducing
  bounded Code DTOs. Include project roles, trust, fork origin, binary and truncated
  flags, inferred stages, terminal state and remote input, editor reveal and pull
  close/reopen. Page files, timelines and logs separately. Keep terminal bytes off
  the change feed. Invalidate `repos`, `repo:<id>`, `worktrees`, `worktree:<id>`,
  `git-profiles`, `terminals` and `terminal:<id>` after commit.
- Reuse R103's runtime types and `SessionView.notEnforced`. Extend
  `guardrails.enforcement` with a session selector paired with the selected agent,
  minimal guarantee, target,
  version and uncovered rows. Keep `runtimes.capabilities` free of a second matrix.
  Distinguish the two ACP activations in flag and login selection. Support CLI
  credentials, probes, account removal, ACP connections and subscription choices
  through existing provider flows. Test shared slugs across CLI and API profiles.
  Keep local install key `hst_local`, null session host and `local` grant distinct. Keep `providers.subscriptionOptions` local,
  projected from the same detection state as `runtimes.list`.
- Freeze the L05 §3.2 event conversion, process and auth notifications, usage,
  rate limits, full-access audit and cap, and rate-limited bridge rejection.
  Separate L20 §3.6 persisted events from live notifications. Register versions,
  upcasters, L18 payloads, search and inbox effects, typed failures and both locales.
  Wire status counts and ports to actual producers. Distinguish unknown from zero.

### 2.2 Data, lifecycle and ports

Recheck the migration tail (`20261223000900` at entry). Register new timestamped
STRICT migrations in dependency order. Preserve checksums of applied files.

| Owner                  | Storage and invariants                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Providers and runtimes | Reuse M2 credential, quota and usage fields. Add the local partial unique index on runtime for CLI credentials without a config directory. Seed missing supported connections. Create `runtime_installs`, `acp_agents`, `runtime_disclosures`, `runtime_full_access_acks` and `runtime_sessions`. Index acknowledgements by runtime, target and revocation. Key session state by session and agent, including credential, real root, mediation, resume id, last sequence, guarantee, missing rows and acknowledgement reference. |
| Projects               | Create `git_profiles`, `repos` and `worktrees` with default, identity, trust, script hashes, primary tree and `origin_pull_head` constraints. Add the conversation worktree reference. Reuse M3 checkpoint rows including both 40/64-character tree fields, processes, holds and tool executor. Keep `trusted_folders` authoritative.                                                                                                                                                                                            |
| Forge and terminal     | Create `review_notes`, `pipeline_explanations`, `koda_pulls`, `forge_objects`, `forge_sync` and `terminals` with L20 §2 keys, indexes and blob ownership. Keep durable authorship separate from evictable cache. Add `issue_links` with the real task foreign key at the L17 boundary. Defer host foreign keys and host-specific system-login uniqueness to M10.                                                                                                                                                                 |

Test empty creation, populated M5 upgrade, failed upgrade rollback, reopen, invalid
rows, uniqueness, deletion, backup, restore, import sanitization and wipe. Recheck
foreign keys and prior data. Drop foreign install projections and never run an
imported executable path. Verify signed grants before use. Test locked revocation,
tampering, replay, stale process cleanup and recovery of interrupted work.

- Extend [Code](../../src/core/code/index.ts) and [runtimes](../../src/core/runtimes/index.ts)
  through `ports.ts` and public exports. Preserve the knowledge reader, restricted
  HTTPS and account pinning. Inject checkpoint, changed-path, selective restore,
  branch, search, event source, sign-in terminal and issue-import ports in composition.
  Keep internal operations off public RPC.
- Extend Workspace with PTY control, replay and listening-port support. The existing
  [streaming spawner](../../src/core/api/compose/streaming-spawner.ts) needs a PTY
  path. Activate the reserved `ptyHost.port` bridge. Supervise a dedicated utility
  process from main and provide a Node equivalent for headless Core. Keep Electron
  imports outside Core. Isolate the native binding and parser from the Core thread.
- Reuse pinned Octokit, GitBeaker, YAML, pg, pg-cursor and libpg-query. Validate
  native ABI and packaging for node-pty, headless xterm, serialization and renderer
  xterm. Apply the PTY and SDK decisions in §3.2 before freezing dependencies.
  Record ADRs for new dependencies, schema and process boundaries, alternatives and
  consequences. Freeze lockfile, shared configs and module interfaces before parallel
  work. Publish the team brief with the exact base, file owners and integration order.

## 3. Waves and acceptance

### 3.1 Missing identifier ledger

Use one title per numbered criterion with the chapter and number visible to
`spec:coverage`. Prove all variants in the body or linked cases. A matched title alone
does not prove that a caller reaches production code.

| Primary suite                        | Open identifiers                                | Count |
| ------------------------------------ | ----------------------------------------------- | ----: |
| Runtime protocols and lifecycle      | L05 AC 1, 2, 4–44                               |    43 |
| Projects, Git, forge and terminals   | L20 AC 1–45                                     |    45 |
| Git and environment                  | L03 AC 25, L08 AC 23, 29, 41, 42, L28 AC 11, 23 |     7 |
| Credentials, metering and onboarding | L04 AC 19–21, 26, L26 AC 18                     |     5 |
| Sessions and authority               | L06 AC 25, 52, L09 AC 51, 52, L10 AC 33         |     5 |
| Bridge and database                  | L15 AC 15, L16 AC 28                            |     2 |
| Total                                |                                                 |   107 |

Additional named retests include L05 AC 3, L06 AC 21/22 Git and 53 handoff,
L08 AC 43 forge dispatch, L09 AC 34/76 CLI enforcement and external runs,
L16 AC 12/18/27 profile choice, account isolation and native coverage. Repeat R548,
L13 AC 24 and L07, L12 and L14 catch-up, skill lifetime and artifact scans.
Track these separately from new identifiers and the later producer runs in §5.3.

### 3.2 Wave 0 — verification and feasibility

Reproduce the nine references with `git grep -in m6-verify 60df5345 -- 'docs/spec/logic/L*.md'`.
Record version, platform, primary source, date, reproduction, expected and observed
result and limits in [the verification log](../testing/verify-log.md). Update the
owning tables with corrections. Keep simulations, unauthenticated observations and
authorized vendor checks separate.

- Compare Git 2.39 and the newest supported release. Bundle the config documentation
  snapshot and registry under `test/fixtures/git-config/`. Classify each command or
  transport key as fixed, enumerated or demonstrably unreachable. Exercise proxy,
  helper, rewrite, submodule, merge fallback, global LFS and local filter cases.
  Reproduce Git 2.39.5, 2.54.0 and 2.56.1 results with both object formats.
  Use `-c submodule.recurse=false` for worktree creation and
  `--no-recurse-submodules --end-of-options` for Git clone, fetch, pull and push.
  Retest the built-in merge fallback for conflict markers and retained stash.
  Inject an extra command key to prove the completeness check fails.
- Cover named hooks in config review, hashing and execution. Git 2.56.1 ran the
  configured pre-commit command even with an empty `core.hooksPath`. Exercise
  both name and event controls, including their combination. Require zero marker
  invocations on hardened paths and a positive control for approved hooks.
- Apply R2327 to L08 §5.12 at freeze. LFS 3.3.0 and 3.8.1 rejected
  `--end-of-options` in all four Git 2.39.5 cases. Test `git lfs push --` with
  a validated remote and full ref. Check the staged pointer, object delivery
  before ref publication, exactly one upload and no ref update on transfer failure.
  The filter repopulated a writable hooks directory. Pair a protected non-directory
  hooks path with disabled configured hooks and repeat the loopback test per OS.
- Recheck Bitbucket draft state, token-specific Git username, fork head and API
  support. Verify action scopes, host and pagination behavior for all three forges
  and the M5 native catalogue. Distinguish advertised operations from tested ones.
- Normalize only the staged darwin-arm64 node-pty 1.1.0 `spawn-helper` copy from
  0644 to 0755 before signing. Leave the package store untouched. Isolated Electron
  45.7.0 utility processes passed the PTY size and screen serialization probe on
  Linux and macOS. Repeat through application supervision and the packaged build.
- Replace deprecated `@github/copilot-sdk` 1.0.34 with `@microsoft/copilot-sdk`
  2.0.15. Select the user's CLI 1.0.128 explicitly and isolate its environment.
  Check the packaged dependency tree for accidental optional runtime binaries.
  Neither version detection nor an anonymous probe establishes account access.
  Keep all runtime flags off by default.
- Revalidate ADR 0003 and L05 §§5.3–5.13 per CLI version and OS. Pin
  `resources/runtimes.json` separately from MCP managed runtimes. Verify minimum
  versions, executable and installer, model/effort, auth and quota probes, tool
  names, callback timeout versus longest approval, mediation, bridge delivery,
  sandbox nesting, resume, one-shot, isolated home, Copilot transport and the
  actual L12 skill directories. Record policy blocks, disclosure and full-access
  versions. Do not infer support from presence on PATH. Document the L05 §10.1
  checks needing a signed-in user or another platform.

### 3.3 Wave 1 — Git, worktrees and PTYs

Run all Git fixtures twice, with SHA-1 and SHA-256. Assert full object round trips
through SQLite, RPC, logs, notes, events, cache, checkpoints and merge guards.
Reject the wrong format for the repository. Preserve local work on unsupported forges.

1. Use the L08 §5.12 registry for trust review, hashing and argv construction on
   every path. Test one marker per key in both trust states. Validate effective
   fetch and all push targets (`remote get-url --push --all`), ref, branch, path and remote before use. Reject unsafe
   inputs before spawn. Test global signing, custom merge drivers, hooks, LFS,
   network failures and credential prompts under confinement. Pass the SSH agent
   socket and batch command only to Git. Keep the alternate index variable Core-owned.
2. Register a passive project from an approved path or hardened clone. Expose a
   redacted review through a local-only `getRepo` preview option and recheck the reviewed folder and Git digests at
   confirmation. Sign folder trust and update the repo in one transaction. Exercise
   locked vault, changed includes, hooks and config, auto-fetch, revocation and
   restored state. Keep script approval, disabled MCP imports and skills independent.
3. Exercise branch, issue, pull and checkpoint creation, include/link limits,
   symlink and junction escapes, setup/archive hashes, failed setup, dirty and
   primary refusal, session locks, cache cleanup and restart reconciliation.
   Removing a project forgets it without deleting user files. Serialize index
   mutations separately from the worktree writer reservation. Test watcher loss,
   polling fallback, stash conflicts, binary/truncated diffs, discard and reveal.
4. Register `git_status`, `git_diff`, `git_log`, `git_show`, `git_branch`,
   `git_switch`, `git_stash`, `git_commit`, `git_fetch`, `git_pull` and `git_push`
   through L08. Derive dynamic execute, publish and delete classes from the actual
   operation. Exercise hook refusal, protected branches, leases, fork-target
   constraints, commit retries, push uncertainty and no second dispatch.
5. Exercise actual PTYs, resize, rename, kill, close, limits, snapshot and replay,
   reload, lag pause/resume, crash and restart. Save bounded scrollback, protect
   private input and redact before storage and display. Keep sign-in argv internal.
   Prefill an installer without sending Enter. Sample only owned listening sockets,
   use the immediate output hint and verify appearance and removal, idle shutdown
   and unavailable states on each platform. Keep agent shell execution separate.

### 3.4 Wave 2 — CLI adapters, credentials and enforcement

- Resolve the credential and runtime before enqueue and on resume. Update
  `engine/queue/enqueue`, `api/compose/runner-routing`, runner injection, context,
  title, model policy and memory consolidation. Test a native control and each
  external path through the same validating client. Assert selected runtime in the
  database, actual process input and event output, including the absence of a
  parallel native request.
- Implement the stream-json, app-server, Copilot and ACP adapters including Grok
  through ACP. Use scripted peers behind the real process and parser. Cover partial
  frames, malformed data, permission denial, input, mode, resume, tool events,
  context and compaction, cancellation, process exit, idle eviction, busy cap,
  duration cap, kill escalation, boot cleanup and lost handles. Validate one-shot
  roles with no tools, isolated cwd and per-call degradation after 60 s or bad output.
  Prove a later call succeeds.
- Check the effective App Server `approvalPolicy` and sandbox returned on thread
  start and resume, including one-shot and taint-driven policy changes. Compare
  the protocol fields with the requested L05 §5.7 pair after schema validation.
  TOML `approval_policy` configuration cannot prove the active thread policy.
  Refuse a missing, unknown or weaker result before sending a turn. Test the
  refusal with a peer reporting `never` for a requested `untrusted` policy.
  Exercise shutdown deadlines and process cleanup even after successful startup.
- Detect outside workspaces. Revalidate user paths, trust exact ACP launch data and
  revoke on edits. Exercise flags off, disclosure drift, vendor blocks, prohibited
  sign-in methods, installer review, isolated homes, system duplicates, status
  probe, expiry and removal. Never inspect the CLI's login files. Verify child
  environments and temporary file cleanup, including abnormal exit.
- Use L05 §5.9's 13 letters per mode, target, mediation, login and sandbox. Show
  every weakness. Apply the explicit row exclusions, including unreported budgets.
  Submit only the displayed delta for an explicit agent and session or agent and
  target. Combine it with still-valid coverage and require the complete current set.
  Recompute full-access coverage at confirmation and dispatch with `M = O < A < N`.
  Restrict acknowledgement to the desktop. Verify signed rows, stale versions,
  revocation while locked, immediate cap and restart in plan when unmediated.
  Preserve tainted, unattended and device caps. Verify external acknowledgements
  independently on every intake, including switch, changed host and weaker rows.
- Give the child only the Koda MCP bridge. Authenticate the session, reject expired
  or replayed requests without stopping valid work and rate-limit audit. A verified
  challenge proof under another active process key ends the affected session with
  `runtime.bridge_cross_session`. Re-evaluate each call, grant only once and fail closed on bridge loss.
  Unmapped kinds carry execute, write and network. Hold the slot during approval,
  interrupt before expiry hold, exercise the callback deadline, exact retry,
  changed arguments and continue-without. Prove an actual MCP fixture receives
  the call and the CLI receives no downstream credential.
- Track usage and rate-limit events by turn, model and sequence, cumulative deltas,
  duplicates, unknown, explicit zero, stale windows, peaks, reset and reboot.
  Enforce crossing consent before fallback. Open handoff on runtime change,
  including fallback. Preserve same-runtime fallback behavior. Test the bounded
  8,000-character summary and ledger charge, six-message tail, inherited taint,
  CLI-only degradation, kill switch and failure retaining the previous session.

Exercise L05 AC 22, 28–30, 36–37 with controlled SSH and host-link peers. Verify
supervision, stream-local forwarding, authenticated TCP fallback before any body,
both forwards refused, unavailable helper, narrow host credentials, isolated login,
bundle privacy and loss of link with process group cleanup within 15 s. Run the
L20 AC 20 container fixture for status, commit, push and PTY including tmux
recovery. Test host sign-in and mirrored fork with the specified fakes. L20 assigns
AC 34, 35 and 41 to M10. Keep all three in the initial allocation. The agentless
SSH checks, scoped credential relay and Windows tier-2 helper need the M10
transport described in §5.3, even where the test uses a simulated host.

### 3.5 Wave 3 — forge, accounts and native connectors

Start with the [existing native handlers](m5-reports/native.md) and inventory each
catalogue operation, its account, scopes, grant, request, response and revoked case.

- Reuse Git profile validation, enforce one default and compatible account per
  host, test migration on removal and the 30 s undo limit. Reuse credential-channel
  transport with separate checks for repository writes and Bitbucket. Preserve
  the knowledge reader's narrower grant. Verify every helper request against the
  chosen account, protocol, host, port and path, including rewrites, redirects,
  sign-out and grant changes. Exercise GitLab `push_branch` through actual Git.
- Test GitHub including enterprise, GitLab and Bitbucket through guarded clients
  and loopback peers. Bind pages to account, origin and resource. Exercise cycles,
  304 cache retention, rate limits, retry timing, offline recovery, account changes,
  `sync_jobs` and ambiguous writes. Follow validated log redirects without credentials.
  Exercise authenticated REST pipeline dispatch with operation-specific permissions.
- Negotiate GitLab `repository_object_format`. Extend the M5 approval validator
  beyond 40 characters and test matching SHA-256 and actual format mismatch.
  Publish only submitted review notes. Test unrelated drafts, partial publication,
  unsupported selective batches and a response that weakens the requested action.
- Send the approved head where the vendor enforces it atomically. Otherwise
  require explicit acceptance of the race, reread and compare immediately before
  dispatch, and reject drift. Keep Bitbucket merge available. Poll a queued 202
  to a confirmed outcome before cleanup. Preserve linked issues alongside the
  retired native tracker state. Test review ownership, outdated lines, threads,
  merge methods, auto-merge, authorship and deduplication across hooks and polling.
  Verify hook permission failure, search indexing and removal.
- Parse workflow YAML safely with bounded expansion and stage fallback. Test
  running versus completed logs, resume offsets, ANSI filtering, retries, cancel
  and dispatch. Exercise real session creation for comment delivery, review,
  fix and read-only explanation with untrusted capped tails and ledger purposes.
  Implement `assignIssue` against `work.importIssue`. Require the real producer
  before starting any side effect on desktop. Test the port contract with a fixture
  and track the real task, link and user-started session through M7.
- Complete Gmail, Calendar, Drive, YouTube, Dropbox, Microsoft, Zoom, Shopify,
  Trello, Bitbucket, Postgres, regional Intercom REST and Vercel token paths.
  Exercise identity, pagination, scope changes, partial results, retries and
  uncertain dispatch. Verify Graph site discovery, export fields and safe
  downloads. Repeat selection, sync and deletion through knowledge. A fresh
  enumeration replaces old selections even with no removal list. Reject truncated
  replacement and retain the last valid data on failure.
- Gate each ready method consistently in catalogue discovery, account views and
  native composition. Keep unrelated methods gated. For PostgreSQL only, accept
  a connection string through Secure Form and typed nonsecret TLS and timeout
  options. Validate the destination in Core. Default to verify-full off loopback.
  Bind explicit require or disable consent to the account and exact host, and
  recheck on reconnect. Show role write capability as true, false or unknown.
- Exercise list_schemas, list_tables, describe_table, query and explain through
  a linked agent. Expose execute only with signed write scope. Keep inventory
  conservative. Parse the actual SQL before policy, validate one statement and
  classify execute as write plus delete for destructive or uncertain operations
  per L16. Never apply Always allow to delete. Recheck signed authority and the
  exact operation immediately before dispatch, including after approval.
- Use extended protocol throughout. Enforce read-only transactions for reads,
  separate transactions for writes, a 1,000-row and 1 MiB result bound and one
  pooled connection per account with five-minute idle expiry. Set the per-account
  timeout to 1–300 s, default 30 s. Allow the server deadline plus cleanup in the
  outer budget while honoring earlier cancellation. Verify cursor closure,
  rollback, connection disposal and recovery after timeout or disconnect.
- The isolated PostgreSQL 15.20 probe with parser 180006 observed 15 extended
  statements and zero simple ones. Repeat through Core on Linux with the full
  L16 AC 28 corpus. Prove refused SQL never reached the server and data stayed
  unchanged. Check writes from a function, timeout, grant loss, invalid TLS,
  trusted CA, host mismatch, explicit opt-in and isolation between accounts.

### 3.6 Wave 4 — production composition and renderer

Exercise the following through `src/core/api/compose/` with the real router, temporary
database and normal startup. Substitute only external peers where necessary.

| Boundary                 | Evidence                                                                                                                                                                                                                                                                                                                                      |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Project → session → tool | Resolve real worktree roots and repo-scoped egress from the actual run. Refuse missing or untrusted trees before output-directory fallback. Start two write runs in different conversations on one tree, observe the hold and release, and allow concurrent readers. Verify a second repository gets no access from the first.                |
| Checkpoint → rewind      | Use a private index and refs at both run boundaries. Reserve the worktree during restore. Verify HEAD and branch conflict, local edits, selective deletion, skipped files, timeout, retention, unrelated paths and real index unchanged. Reopen and repeat. Retain preimage rewind for other roots.                                           |
| CLI → context → files    | Bind slash commands, usage and compact to the selected handle. Advance catch-up only after start. Exercise overlapping physical-root leases, skill edit taint, mediated writes, quarantine, post-run artifact scan and release on exit. Verify external cwd is the sole root, with no project instructions, extra roots or disallowed tools.  |
| Integration → CLI        | Exercise bridge access, waiting, reply, sign-in and account waits in the M5 composition files. Preserve run, principal, account and audience checks when replacing native-only selection. Recheck consent and grants after listing. A rejected external event creates no run. Keep integration delivery separate from the process MCP bridge. |
| Terminal → client        | Verify desktop and headless attachment, replay buffer overflow, slow client, reload, kill, PTY host failure and fresh restart. With device fixtures, test desktop approval, exact device-terminal grant, eight-hour expiry and invalidation on restart, revocation or stop. Exercise sign-in separately from general terminal creation.       |

Migrate `changes-store`, `review-store` and `shared/git-profiles/store`. Keep layout,
drafts and view preferences local. Replace legacy reads including ChatPage, entity
cards, BranchPopover, ProfilesGroup and GitProfilesLoader. Test invalidation, stale
results, paging, cancellation, reconnect, empty and unavailable states. Remove
fixture agents and timers from production. Retain all L20 §9 actions, streamed
terminal and explanation, trust review, diff notes, stash, fork guidance, role
selection, account state and script approval.

Exercise Labs, installer, sign-in, provider and onboarding selection, effort,
handoff, permission menus, audience dialog, profile defaults and session settings.
Check the persistent marker in chat, sidebar, approval and work details until
the effective mode changes. Cover English and Brazilian Portuguese, keyboard
access and refusal recovery. Mirror every new path in the mock, update
`MOCK_IMPLEMENTED`, behavior list and ratchets. Test both transports with validated
success and refusal cases. Keep fixtures confined to mock and tests.

## 4. Security and review

Trace allowed and denied calls from the authenticated channel to the actual effect.
Change trust, target, credential or approval between decision and execution. Verify
redaction across chunks, history, persisted events, search, audit, replay, logs,
errors, exports and child environments. Keep secrets in Core and use Secure Forms
for sensitive inputs. Check caller isolation, duplicate requests, partial failures,
crash recovery and denial without side effects.

Allow at most three read-only adversarial rounds across M6. Cover Git and trust,
PTY and OS boundaries, CLI and policy, native connectors and SQL, composition,
renderer and contract parity. Record every finding and severity. Reproduce each
defect with a failing regression before correction and repeat the affected
integration path. Reserve the last round for blocker verification. If a blocker
survives, record options and recommendation in `decisions-pending.md`, keep the
gate open and advance only independent work.

## 5. Merge, verification and exit

### 5.1 Execution and budgets

Integrate one owned change at a time with a clean merge and `pnpm check` after
each. Preserve both sides of shared routes, composition and evidence. Record
revision, command, exit status, counts and skips. Run heavy checks serially.
Record cold and warm measurements, sample sizes, platform, fixture, exclusions
and misses. Keep failed measurements visible.

| Workload | Required observation                                                                                                                                                                            |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L05 §8   | Native dispatch overhead ≤50 ms excluding context, warm external turn ≤1 s and hook-to-decision p95 ≤20 ms excluding human time. Detection and probe stay off startup.                          |
| L20 §8   | 1,000 changed files on local SSD ≤150 ms, worker parsing above 2,000, first UI byte of a 1 MiB diff ≤100 ms. Verify 300 ms coalescing and one status request in flight per tree.                |
| L27 B24  | Send 5 MiB/s for 30 s with a client. Count bytes at both ends, zero lost, no Core parser calls and Core event-loop p99 ≤20 ms. Check pause/resume above limits, frame delivery and idle timers. |
| L27 B25  | Warm 100,000-file W-repo with 2,000 changed files, 200 untracked and three oversized files. Check ≤2 s deadline and p95, skipped paths and sizes, no leaked index or ref after timeout.         |

### 5.2 Exit gate

- [x] Publish the 0.7.0 inventory, migrations, ADRs and public port changes with
      the affected L-docs, reconciliation entries and architecture updates.
- [x] Account for all 107 assignments, retests and nine verification references.
      List partial evidence, platform skips and missing producers separately.
- [x] Prove production routes and both contract legs, including streams, typed
      failures and the absence of accidental stubs. Recount 27/32 and legacy calls.
- [x] Exercise real local Git, PTY, CLI protocol peers, MCP, loopback forges,
      PostgreSQL and the composed scenarios above. Publish budget results.
- [x] Close findings with regression evidence and severity counts by round.
- [x] Record serial `pnpm check`, `pnpm format:check`, `pnpm build`,
      `pnpm test:contract:real`, `pnpm e2e -- --trace off` and Electron smoke
      (`xvfb-run -a pnpm e2e:electron` on Linux). Include coverage and conflict checks.
- [x] Verify Linux, macOS, Windows and contract jobs at the cited revision, including
      actual sandbox execution, Windows junctions and ConPTY. Investigate failures
      under load and rerun the affected matrix.
- [x] Update the [handoff](handoff.md), checklist and [phase plan](logic-phase.pt-BR.md)
      from measured evidence. Record closure only when all gates pass.

### 5.3 Later producers and retests

These are additional runs. Exercise the M6 seams now. Mark incomplete variants
explicitly until their required environment or producer exists.

| Owner | Remaining integration proof                                                                                                                                                                                                                                                                                                                                                        |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M7    | Real task creation and issue links, S5 from assignment to failing-check repair on three OSes, Linear/Jira, channel participants, task reassignment, routine taint, external intake, hooks, notifications, Discord Gateway client selection and Postgres LISTEN. Repeat L05 AC 23/26/39, L09 AC 52/76 and L10 AC 33 with live producers. Keep L16 AC 32/40 here.                    |
| M8    | Reconcile per-model usage, review, explanation and handoff costs with reports. Verify actual ports, terminal and sync status in the bar.                                                                                                                                                                                                                                           |
| M9    | Recheck computer-use isolation, interruption and kill alongside live CLIs and terminals.                                                                                                                                                                                                                                                                                           |
| M10   | Ship host foreign keys, per-machine login, cloneOnHost, paired principals, remote input, agentless and remote Core transport. Repeat L05 AC 22, 28–30, 36–37 and L20 AC 20, 29, 34–35, 38–39, 41 with the actual transport. Include S18, forwarding refusal, host sign-in, process groups, mirror fork, credential relay and tmux recovery. Keep L15 AC 32 and L08 AC 13 SSH here. |
| M11   | Recheck B24/B25 and full-load performance, signed PTY and helper packaging, Windows Job Objects, orphan cleanup, actual sandbox coverage and the release checklist. Owner registrations, real accounts and authenticated vendor smoke remain external until exercised.                                                                                                             |
