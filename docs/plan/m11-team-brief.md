# M11 team brief

Read the [work breakdown](m11-work-breakdown.md), decisions R4560 to R4574 and R5260 to R5293, then the sections of
[L27](../spec/logic/L27-performance.md), [L28](../spec/logic/L28-testing-quality.md) and
[L29](../spec/logic/L29-packaging-release.md) that belong to your cases. The work of one wave starts from the same commit, after
the freeze of contract 0.12.0.

The coordinator owns `src/contracts`, migrations, `core/api/compose.ts`, the router, dependencies, lint and TypeScript
configuration, `ci.yml` and the evidence index. Ask before you need a change there.

## What exists

- `pnpm package` builds the app of this system with one configuration, `electron-builder.config.ts`, and `scripts/package/`. The
  fuses, the size limit and the list of missing parts are checked there. `Koda --smoke` starts the packaged app and proves each
  native part. The job `package-smoke` does both on six runners.
- `src/contracts/build-manifest.ts` is the one schema of the build manifest, and `src/core/kernel/minisign.ts` verifies a
  signature with `node:crypto`.
- `scripts/package/publish` holds the steps of a release that do not need an account: fetch and check each pinned archive, then
  check a folder with everything that will be attached. Its test runs them on a release of fixtures.
- `pnpm bundle:host <target>` makes the eight bundles of a host. `portable` is built and nothing offers it yet.
- `src/main/prepare-removal.ts` reads the flag, starts nothing and says so (R4549). `src/main/crash-file.ts` writes what main
  knows of its own crash to a local file. `src/main/quit-gate.ts` counts active runs before the app quits.
- The settings `updates.auto`, `updates.channel`, `diagnostics.crashUpload.enabled` and `diagnostics.crashUpload.endpoint` have
  been in the registry since M1 and nothing reads them.
- The About screen answers "Check for updates" after a fixed 1.4 seconds. No build may keep that.
- The reader pool of ADR 0190 reads reports. Search still reads from the thread that writes.

## Rules

1. **A number is measured or absent.** No screen and no report shows a value that nobody measured on that machine.
2. **Main trusts bytes, not servers.** Verify once and hand on the same bytes. A second request to a feed is a defect.
3. **An allow list builds what leaves.** A crash report is made from fields that are known to be safe. Never clean a text and send
   it. Put a canary in each place that content can come from.
4. **Off means off.** With the switch off nothing is written, queued or asked of the network. Prove it with the egress guard.
5. **A person can always go back.** An update, a removal and a restore each keep what they replace, or say before that they do not.
6. **Dry runs are code.** A step of a release that only a real release can run needs a reason. Everything else runs in CI with
   fixtures and a test key.
7. **Speed keeps behaviour.** Measure, change one path, run its functional suite and measure again. Write both numbers down.
8. **Say what is not verified.** Signing, notarisation and real machines stay "not verified" until the owner has done them.

## Wave 1

| Owner | Folder                                                                   | Cases                                        |
| ----- | ------------------------------------------------------------------------ | -------------------------------------------- |
| D1    | `core/diagnostics`, `main/crash`, `main/prepare-removal.ts`, NSIS script | L29 AC 15, 16, 20. L01 AC 29, 35. L02 AC 30. |
| H1    | `helpers/desk`, `core/hosts/install`                                     | The rest of L29 AC 25. The `portable` offer. |

- **D1.** The ring and the list of slow operations are in memory and small. The statement timer of the writer thread and the event
  loop monitor feed them, and both cost nothing that a budget would see. The envelope is built in the Core by a function that main
  calls too, for its own crashes and for a minidump of the start before. The parser of minidumps reads module names and offsets, has
  a size limit and a property test. The export goes through the redactor of L03 and replaces the home folder. Removal runs its steps
  in the order of the contract, goes on after a failed one and reports each. The screens are Settings › Privacy & data and the example
  of a report.
- **H1.** `koda-desk` for macOS is an app of its own, `Koda Desk.app`, because the system grants the screen to an app. The one for
  Windows is a program beside `koda-winsup`. Each answers the protocol of the one for X11. Without a real desktop here, CI proves what
  a runner can, and the rest is on the manual checklist. `portable` is offered only to a POSIX host that passes the self-test of the
  driver and fits no other target, after the text of L24b §5.29.

## Wave 2

| Owner | Folder                                                       | Cases                                                 |
| ----- | ------------------------------------------------------------ | ----------------------------------------------------- |
| U1    | `main/updates`, `core/updates`, About, the safe-mode screen  | L29 AC 5 to 10, 14. L01 AC 8.                         |
| R1    | `release.yml`, `rollout.yml`, `pages.yml`, `scripts/release` | L29 AC 11, 12, 19, 23.                                |
| F1    | `perf/`, readers, slow writers, lists and idle               | L27 AC 1 to 9, 13, 14. L01 AC 19. L02 AC 2. L25 AC 5. |

- **U1.** One pure state machine for the table of L29 §4.1, one reader of feeds, and `electron-updater` behind a port that gets
  the verified copy. The pre-update backup of L02 §5.8 is written by the migration step, and going back is a request that the next Core
  carries out (R5289). "What's new" comes from `app.started`. The phone sees the state and no button.
- **R1.** Every workflow calls scripts that a test runs with fixtures. No secret appears in a log, an argument or an artifact. The
  owner's accounts change the track and never the code path.
- **F1.** The seed and the harness come first, with a baseline of today. Then the known misses in the order of the breakdown.

## Wave 3

| Owner | Folder                                                | Cases                                         |
| ----- | ----------------------------------------------------- | --------------------------------------------- |
| Q1    | `test/`, `@core-flow` suite, property tests, fixtures | L28 AC 3, 4, 6, 8, 10, 14, 15, 21. L03 AC 39. |
| S1    | The small debts of earlier milestones                 | The list "Inherited items" of the breakdown.  |

## Before you hand back

The same as in M10: your folders, the composed suites that they touch, typecheck, ESLint and Prettier. A package with a screen brings
both languages, the mock Core and the three accessibility passes. Report each case with its level, what a person sees, what you could
not verify, and where it can be.
