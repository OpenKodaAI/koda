# M11: release

Written at `d7769afb` and checked again at the freeze, when P1 and the first half of H1 were done. See the [handoff](handoff.md) for
inherited work. [L27](../spec/logic/L27-performance.md),
[L28](../spec/logic/L28-testing-quality.md) and [L29](../spec/logic/L29-packaging-release.md) own the detailed behavior.
The decisions below are in the [reconciliation log](../spec/logic/RECONCILIATION.md) too, with those that the packages add. All exit
checks are closed, see section 5.

## 1. Baseline and risk

| Measure     | State before M11                                                                                                                                                          | M11 target                                                                           |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Criteria    | 51 assigned: L01 AC 8, 18, 19 and 29, L02 AC 2 and 30, L03 AC 12 and 39, L25 AC 5, L27 AC 1 to 9, 13 and 14, L28 AC 3, 4, 6, 8, 10, 14, 15 and 21, L29 AC 2 to 23 and 25. | Each one has a passing test, or a recorded condition that only the owner can meet.   |
| Packaging   | electron-builder reads `package.json`. Two pack hooks and a manifest without pins exist. No fuses, no prune step and no smoke run.                                        | One configuration file, fuses, prune, size gate and `--smoke` on six native runners. |
| Updates     | The About row uses a fixed answer.                                                                                                                                        | The state machine of L29 §4.1 with a signed feed in three modes.                     |
| Release     | One workflow, `ci.yml`.                                                                                                                                                   | `release.yml` and `rollout.yml`, both with a dry run that CI executes.               |
| Performance | Single measurements in the reports of M4 to M6, with misses.                                                                                                              | `pnpm perf` with one result for each budget and a counter gate.                      |

| Risk                                                    | Response                                                                                    |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| A packaged app fails where the development build works. | The packaged smoke run is the first work package. Every later one repeats it.               |
| A fuse breaks a feature that forks the app binary.      | Read the ConPTY process list inside the PTY host before `RunAsNode` goes off (R4085).       |
| A release signs or publishes something wrong.           | The dry run uses fixture artifacts and a test key. Only the owner starts a real release.    |
| A performance fix changes behavior.                     | Change one path at a time with its functional suite and a measurement before and after.     |
| CI time grows past its value.                           | Packaging and performance run on the working branch and `main`, never on each pull request. |

## 2. Decisions

| #     | Topic                    | Decision                                                                                                                                                                                                                             |
| ----- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R4560 | What M10 leaves          | M10 builds the Linux helpers and the `linux-x64` Core bundle, because its host tests install them. M11 completes the matrix of L29 §5.6 and signs it.                                                                                |
| R4561 | Commit messages          | Drop commitlint and Conventional Commits. The history and `AGENTS.md` use `area: imperative subject`, and rewriting it would help nobody. `git-cliff` groups the release notes by area.                                              |
| R4562 | Process trees on Windows | `koda-winsup proc` starts each long-lived child in a Job Object that ends with its owner. L24b needs the same helper for hosts, so no native addon is added. A build without the helper keeps `taskkill` and says so in `processes`. |
| R4563 | Local runtime helper     | `koda-hook` is a C program with no runtime dependency, built from `helpers/hook/`. It shares its protocol fixtures with the JavaScript entry, which stays for development.                                                           |
| R4564 | Keychain addon           | `koda-keychain` is built for macOS from `helpers/keychain/` with N-API and only two operations. Without it the anchor stays where L03 keeps it today, and the state says so.                                                         |
| R4565 | Feed signature           | Verify minisign with `node:crypto` (Ed25519 and BLAKE2b). The format is small and has published vectors, so no library is added. Signing in CI uses the `minisign` program.                                                          |
| R4566 | Updater                  | Add `electron-updater`, `@electron/fuses` and `@electron/notarize` at the versions of L29 §5.1, after a check of their current releases.                                                                                             |
| R4567 | Owner secrets            | No workflow run in M11 needs a secret. Without one the build is on the unsigned track. The signed branches are covered by script tests with fake tools and stay "not verified" until the owner adds the accounts.                    |
| R4568 | Runner labels            | Use `macos-15-intel`, `windows-11-arm` and `ubuntu-24.04-arm` when the repository can start them. A missing label falls back to the emulation rule of L29 §5.7 and the report names it.                                              |
| R4569 | Baselines                | Counter baselines are committed from the first green `ci-linux` run. A timing miss is reported with its number and never changes a budget.                                                                                           |
| R4570 | Reader threads           | Search, `quick_check`, backups and vector search move to the reader pool of M8. The writer thread keeps writes, single-row reads and the queries of a running chat.                                                                  |
| R4571 | Slow writes              | The three known writers over 4 ms (history archive, knowledge import and MCP catalogue) commit in batches that end on a time budget from the injected clock, not on a row count.                                                     |
| R4572 | Crash upload             | The envelope builder is an allow list in the Core and main uses the same function. Minidumps are read only for module names and offsets, by a parser with a size limit and property tests.                                           |
| R4573 | Database fixtures        | The first fixture is the schema at the end of M11. Migrations before the first release stay covered by the upgrade tests of each milestone.                                                                                          |
| R4574 | Mutation checks          | L28 AC 3 and 4 alter the mock or the Core through a test hook that exists only with `__KODA_TEST_HOOKS__`. No product file is rewritten during a test.                                                                               |

## 3. Freeze

Contract 0.12.0, frozen on 30 December 2026 on top of the bundles of H1.

- Fourteen procedures: seven of `updates`, three of `diagnostics` and four of `app`. `updates.recovery` and `updates.goBack` are
  new against the first list (R5289). `updates.status` is the only one that a phone can read. The inventory is 641 procedures, 638
  without the test hooks.
- Nine error codes and five events, none of them stored.
- The bridge carries `update.state` to the Core and seven calls to main. The list of messages without a schema is empty and gone.
  A client of the desktop may have no window (R5291).
- `restore-request.json` has a second form, `go-back`, and the Core a new exit code, 76.
- No table and no migration. Main owns `update-state.json` and `update-bucket`.
- `releaseRoutes` answers `rpc.not_found` for a method that no package has built. A package that serves one adds it to `SERVES` in
  `test/contract/m3-coverage.contract.ts`, and to `implemented.ts` when the mock has it.
- A package brings the strings of its own screens and dialogs in both languages. The freeze has those of the errors.

## 4. Work packages

At most three owners work at the same time as the coordinator.

| Wave | Owner            | Files                                                                                                 | Cases                                                                                                    |
| ---- | ---------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| 1    | P1 package       | `electron-builder.config.ts`, `scripts/`, `src/main/smoke/`, PTY host on Windows, job `package-smoke` | L29 AC 2, 3, 4, 21 and 22. L03 AC 12.                                                                    |
| 1    | H1 helpers       | `helpers/`, `core/host`, Core bundles, pins of managed runtimes and browsers                          | L29 AC 13, 17, 18 and 25. L01 AC 18.                                                                     |
| 1    | D1 diagnostics   | `src/core/diagnostics/`, `src/main/crash/`, removal                                                   | L29 AC 15, 16 and 20. L01 AC 29. L02 AC 30.                                                              |
| 2    | U1 updates       | `src/main/updates/`, `src/core/updates/`, the About screen, guided recovery                           | L29 AC 5 to 10 and 14. L01 AC 8.                                                                         |
| 2    | R1 release       | `.github/workflows/release.yml` and `rollout.yml`, feed merge, checksums, dry run                     | L29 AC 11, 12, 19 and 23.                                                                                |
| 2    | F1 speed         | `perf/`, the reader pool users, slow writers, renderer virtualization and idle                        | L27 AC 1 to 9, 13 and 14. L01 AC 19. L02 AC 2. L25 AC 5.                                                 |
| 3    | Q1 quality       | `test/`, `@core-flow` suite, property tests, fixtures, Keychain and restore                           | L28 AC 3, 4, 6, 8, 10, 14, 15 and 21. L03 AC 39.                                                         |
| 2    | G1 to G3 screens | `src/renderer/src/features/`, the mock Core, small gaps of the Core                                   | No criterion of its own: the 89 procedures of 641 that no screen named, and buttons that only pretended. |
| 3    | W2 Windows       | `core/mcp/launch/remote/`, `core/hosts/runtimes/`, `core/hosts/windows/`                              | None: MCP servers over stdio and managed runtimes on a Windows host (R5095).                             |

- **P1.** The smoke run is a flag of the packaged main process. It starts the Core with a temporary directory, loads each native
  module, echoes in a PTY, starts the input driver, calls each helper, reads the fuses back and prints JSON. A failing step names
  the module. The prune step fails on any binary of another platform.
- **H1.** The helpers build on their own system in one CI job. Unit tests run each against a stub channel. The bundle job compiles in
  Debian 11 and Alpine and checks the glibc symbols. Every pin has a script test with a wrong hash and a wrong signature.
- **D1.** Test the envelope with canaries in a message, a path, an argument and a thread name. With the setting off nothing is written
  and nothing is sent. The export asks before it includes a dump and names the risk.
- **U1.** Main verifies the bytes of a feed once and gives those bytes to the updater. Test replay, a wrong channel, a lower sequence, a
  second feed from the same server, staging buckets and a rollback marker with a local server and a test key.
- **R1.** The dry run takes a directory of fixture artifacts and runs every step up to the upload. Real publication stays a manual
  action of the owner.
- **F1.** Build the seed and the harness first and record the baseline before any fix. Then handle, in this order, the inherited misses:
  worker memory of the embedding model, slow writers, the synchronous price quote, cold start and list loading, and the event loop
  under load.
- **G1 to G3.** The list comes from the contract: every production procedure whose name stands nowhere in the renderer. Each gets its screen,
  in both languages, with the mock Core and the three accessibility passes, or a line here that says who calls it. G1 has the vault, trusted
  folders, imports and the security log. G2 has the chat, G3 the agents, providers, tools, knowledge and code.
- **W2.** The nine scripts for a POSIX shell become a small interface with a second implementation in PowerShell 5.1.
- **Q1.** Compare each parser of L28 §5.10 with the property test list. Run the core flows with two workers and two Cores.

### 4.1 Inherited items

No criterion asks for these. Each was found in an earlier milestone and left with a reason. The owner that touches the area takes it,
and S1 takes the rest. At the end each is done or in the delivery report.

| Area      | Item                                                                                                                                                                                                            | Owner       | State                                                                                                                                                                                       |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Settings  | `dateFormat`, `timeFormat` and `timezone` change nothing in about forty places that show a time (L26 §5.5).                                                                                                     | S1          | Done, R5400                                                                                                                                                                                 |
| Settings  | `/settings/shortcuts` and one row of `/settings/appearance` run out of 390 px.                                                                                                                                  | S1          | Done, R5412                                                                                                                                                                                 |
| Shell     | The side panel shows "Waiting for you: {{title}}" without its parameter, and the chat a raw `prv_…` model id.                                                                                                   | S1          | Done, R5294                                                                                                                                                                                 |
| Shell     | Two quick presses of an arrow on a state handle skip one state. `disk_low` never ends. The title of a DM does not follow a new agent name.                                                                      | S1          | Done, R5401 to R5403                                                                                                                                                                        |
| Terminals | "Restart" stays off, because `use-restart-terminal.ts` returns nothing.                                                                                                                                         | S1          | Done                                                                                                                                                                                        |
| Hosts     | One form for the error keys of a host. A Windows host is told to install bubblewrap. "Responder" twice in pt-BR. The title of a password request names the tool.                                                | S1          | Done, R5404 and R5409                                                                                                                                                                       |
| Processes | Only Linux lists the ports that Koda itself uses. On macOS and Windows a listener names itself only in `loopback-http.ts`.                                                                                      | S1          | Done, R5405                                                                                                                                                                                 |
| Processes | The socket name of the runtime bridge is cut without a word above 107 bytes, 103 on macOS.                                                                                                                      | S1          | Done, R5405                                                                                                                                                                                 |
| Storage   | `storage.migrated` is in the catalogue and nothing emits it. Three errors differ in "retryable" between code and text.                                                                                          | U1          | Done (R5451, R5459)                                                                                                                                                                         |
| Integrity | `guardrails.integrity_failed` has no consumer, and no procedure exports the log of decisions.                                                                                                                   | S1          | Done. An item of the inbox tells it since M3, and R5411 exports the log.                                                                                                                    |
| Search    | `search.query` read from the thread that writes: 60 to 65 ms against 50 ms.                                                                                                                                     | F1          | Done: about 1 ms in the container (B21)                                                                                                                                                     |
| Speed     | Not measured yet: import of 1,000 host runs, event to notification, routing in a channel, update of a worker block, sample of the status bar. Code status of 1,000 files on macOS is 587 ms p95 against 150 ms. | F1          | Measured by `pnpm perf`. What stays over its budget is in the delivery report.                                                                                                              |
| Relay     | The image of the relay, Node 24 and a real reverse proxy. The package needs `resources/pwa`.                                                                                                                    | R1          | Done: the image behind nginx and Caddy in `m10-relay-proxy.ssh.ts` (R5484), the phone app in the package.                                                                                   |
| Phone     | The icon exists as SVG only, and iOS wants PNG.                                                                                                                                                                 | S1          | Done, R5410                                                                                                                                                                                 |
| Windows   | Path resolution by handle (R127). `core.autocrlf` of Git for Windows. MCP servers over stdio on a Windows host (R5095).                                                                                         | S1          | See below                                                                                                                                                                                   |
| Desktop   | The Wayland driver of the packaged app has not started anywhere. The app has the icon of Electron.                                                                                                              | S1          | Done, R5408 and R5410                                                                                                                                                                       |
| Release   | `managed-runtimes.ssh.ts` with `KODA_RUNTIME_ARCHIVES`. The network check of the integrations before a release (L16 AC 14). Digests of the MongoDB and Redis servers.                                           | R1          | Done: both runtimes with the real archives; `integrations.yml` checks the vendors every week (R5485); the hashes of MongoDB and Redis equal the catalogue. The first run on GitHub is open. |
| Audit     | `node-forge` 1.5.0 is old enough for the lockfile rule on 3 January 2027. Then `pnpm audit:prod` joins the job `check`.                                                                                         | Coordinator | From 3 January 2027                                                                                                                                                                         |
| Files     | Files over 250 lines, listed in the exit records of M6 to M10.                                                                                                                                                  | S1          | Only files that a correction touches                                                                                                                                                        |

The Windows row, item by item:

- `core.autocrlf` of Git for Windows is read from the Git of the computer (R5111), so a diff in Koda is the one that Git shows.
- R127 stays. Node reaches neither `F_GETPATH` nor `GetFinalPathNameByHandleW`, so on macOS and Windows the check after an open compares the
  device and the number of the file with a fresh look at the path. A native addon for this one call is not worth its place in the package.
- The tray, the notification that Koda goes on, the hidden start and the login item of Linux and of an
  unsigned Mac had a text in L01, L09, L18, L23 and L26 and no code: main answered `tray.setState` with
  an error. Found by the search for things that no package had, and built by the coordinator (R5622 to
  R5626). The same search found the Keychain addon of R4564 without an owner (R5627).
- MCP servers over stdio and managed runtimes on a Windows host came with package W2 (R5540 to R5547).

## 5. Final verification

Closed on 1 January 2027. The [delivery report](m11-reports/delivery.md) has the result of each line.

1. `pnpm format:check`, `pnpm check` on the final revision (once here, and twice on each hosted system; the plan had asked for three
   runs in a row here), `pnpm build`, the real contract, browser and Electron
   suites, the performance run and the packaged smoke run.
2. Every CI job green on the same revision (the checks of pull request 9), with counts of passed and skipped tests by platform and the reason for each skip.
3. The spec coverage report accounts for 1,361 criteria: automated, manual or waiting for the owner, each with its record.
4. 32 of 32 stores, no production procedure that answers `core.internal` or `notImplemented`, and no mock value in the desktop build.
5. An adversarial review of the complete product with at most three rounds, one area for each trust boundary. No open blocker.
6. A security review of the packaged artifact: fuses, contents, permissions, protocol handlers and egress.
7. The user documentation, the README and the manual checklist agree with the build.
8. A delivery report with what is verified, what is not and why.

## 6. What only the owner can provide

| Item                                                      | Effect until then                                                             |
| --------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Apple and Windows signing accounts                        | Unsigned track with its first-launch steps. Signed branches are not verified. |
| Minisign release key                                      | No public release can start. The dry run uses a test key.                     |
| Domain of the OAuth document and vendor app registrations | Sign-in that needs them stays unavailable and says so.                        |
| Provider keys                                             | The conversation of item M17 and `pnpm test:smoke` are not run.               |
| Real machines and phones                                  | The [manual checklist](../testing/manual-checklist.md) is not run.            |
