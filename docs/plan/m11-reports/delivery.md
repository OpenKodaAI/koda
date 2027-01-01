# Koda 0.12.0: delivery report

This is the end of the logic phase (M0 to M11). It says what the product is at
[`e2cabab8`](https://github.com/ryan-mf-eloy/koda/actions/runs/53086378130), how that was checked, what was not checked and why. The records of each milestone stay
beside it: [M5](../m5-reports), [M6](../m6-reports), [M7 and M8](../m7-reports/exit.md), [M9 and M10](../m10-reports/exit.md).

## The result in numbers

| Item                                             | State                                                                                                         |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| Milestones                                       | 12 of 12 closed                                                                                               |
| Criteria                                         | 1,359 of 1,361 have an automated test with their name, 2 stand in the manual checklist, 0 are missing         |
| Contract                                         | 0.12.0: 639 production procedures and 3 test hooks. None answers "not implemented"                            |
| Stores of the screens                            | 32 of 32 read the Core                                                                                        |
| Events and errors                                | 287 events and 622 error codes, each with an owner                                                            |
| Migrations                                       | 86, all published ones unchanged                                                                              |
| Tests in one run                                 | 15,590 passed here in one run of `pnpm check`. 15,506 on macOS, 15,784 on Ubuntu and 14,426 on Windows        |
| Reviews by a reader who had not written the code | M11 alone: 55 findings in two rounds, 6 of them blockers. All are corrected ([record](../adversarial-m11.md)) |
| Open blockers                                    | 0                                                                                                             |

## What was run on this revision

In a hosted Linux container with four processors and 15 GB, with Node 22.24.0, pnpm 10.28.0 and Bubblewrap active:

| Command or check                                                             | Result                                              | Seconds |
| ---------------------------------------------------------------------------- | --------------------------------------------------- | ------: |
| The steps of `pnpm check` and `pnpm format:check`, once                      | 15,590 passed, 245 skipped                          |   3,228 |
| `pnpm build` and `node --experimental-strip-types scripts/release-bundle.ts` | Passed, no test hook in the bundle                  |       4 |
| `pnpm test:contract`                                                         | 308 passed, 285 need the real Core                  |      39 |
| `pnpm test:contract:real`                                                    | 592 passed, 1 skipped                               |     404 |
| `pnpm e2e --trace off`                                                       | 459 passed                                          |     809 |
| `pnpm e2e:pwa`                                                               | 15 passed                                           |     103 |
| `xvfb-run -a pnpm e2e:electron --trace off`                                  | 71 passed, 2 skipped                                |     395 |
| `pnpm test:relay`                                                            | 91 passed                                           |      17 |
| `pnpm test:ssh`                                                              | 106 passed, 13 skipped                              |     317 |
| `pnpm spec:coverage --report`                                                | 1,359 of 1,361 named, 2 on the checklist, 0 missing |       2 |

On hosted machines:

These are the numbers of the [run of `e2cabab8`](https://github.com/ryan-mf-eloy/koda/actions/runs/53086378130), where 32 of the 33 jobs that ran
were green:

| Job                                                                                 |               Passed |     Skipped |
| ----------------------------------------------------------------------------------- | -------------------: | ----------: |
| Every test of `pnpm check` on macOS                                                 |               15,506 |         409 |
| The same on Ubuntu                                                                  | 15,784, and 1 failed |         131 |
| The same on Windows                                                                 |               14,426 |       1,474 |
| Contract with the mock Core, and with both                                          |          306 and 588 |   287 and 5 |
| Browser, main flows with a real Core, app on a phone                                |        459, 8 and 15 |           0 |
| Electron on Ubuntu, macOS and Windows                                               |        71, 64 and 62 | 2, 9 and 11 |
| Hosts over OpenSSH, on glibc and on musl                                            |           105 and 10 |    14 and 1 |
| A Windows host over SSH, from each of two shells                                    |            75 and 75 |     4 and 4 |
| Helpers on five systems                                                             |           146 to 161 |    81 to 96 |
| Host bundle, and its start on five systems                                          |   9, and five starts |           0 |
| The package installed and opened on six systems, and the `deb` on the newest Ubuntu |               7 jobs |           0 |
| Speed                                                                               |         2, 18 and 10 |           0 |

The one failure on Ubuntu was in a test: it moved the clock of a host while a run was still on its way (L24b AC 59). The
[next run](https://github.com/ryan-mf-eloy/koda/actions/runs/53098116580) passed that one and found two more things: a test that
expected an order of two questions, and a notice of the shell of macOS that could stand in the output of a command on a host. All
three are corrected. The last one changes one line of the app, after the complete run above.
The [last run before the merge](https://github.com/ryan-mf-eloy/koda/actions/runs/53124366535) had every job green but macOS, where one
test of 15,507 failed: it read a frame that an Enter had moved on. That test was corrected after it, and
[pull request 9](https://github.com/ryan-mf-eloy/koda/pull/9) was merged when its owner asked for it, before another run.

A test is skipped where what it needs is not there. On Windows that is, among others, the sandbox of commands, which it does not have, and
POSIX shells, sockets and permissions of files. The rest belong to another system, or need a container that a job of its own has. The job `smoke`, which calls real vendors, is
started by hand only, and `perf-trend` runs on `main` only.

## Security review of the package

The `deb` of the job `package-smoke` was unpacked and read.

| What                | Found                                                                                                                                                                                    |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fuses               | No start as Node, no `NODE_OPTIONS`, no inspector. The archive is checked and is the only place that code comes from. Cookies are encrypted                                              |
| Permissions         | No file with setuid, none that everyone may write to, no link that leaves the folder. The installer gives `chrome-sandbox` setuid only on a system without user namespaces               |
| Contents            | No test hook, no private key, no path of the build machine, no source map. The keys inside are the public ones of the people who release Node.js                                         |
| Links               | One scheme, `koda:`                                                                                                                                                                      |
| Way out             | The page may connect only to itself. The addresses in the code are those of vendors, their documents and Node.js. Every call goes through the network funnel of the Core                 |
| Found and corrected | The page of the web build allowed a socket to any address (R5781). The `deb` brought no sandbox for commands, and a library left a `.env` with two harmless lines in the package (R5782) |

## The screens

Fifteen rounds went over every screen after the last feature. The first five gave less text, settings in four groups with the
rare ones folded, requests in a chat raised by a shadow and without a border, logos without a tile and one way back on each page
(R5770 to R5777). The next ten put explanations behind a mark and drew what was told in sentences: the day, projects and runs,
the board, the workflow, automations, permissions, hosts and remote access (R5783, R5784, R5790 to R5818). The effort control has
the look and the motion of Nocthly, with its licence in the notices (R5785). The first start has four steps with one thing to do in
each, on a still ground (R5786), and tests a pasted key at once. Pictures and films in the README were taken again afterwards.

## What a person can do with it now

A local run needs no account of ours: `pnpm install`, then `pnpm dev`. The packages for macOS, Windows and Linux are built by
`pnpm run package --linux` (`--mac`, `--win`). They are unsigned until the owner has the accounts below.

## What only the owner can finish

| Step                                                                                             | Until then                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The release key of minisign, and its public half in the README ([step 1 to 4](../../release.md)) | No public release can start. The workflows stop and say why.                                                                                                                                                   |
| Accounts of Apple and of a Windows signer                                                        | The packages carry `-unsigned` in their names, and a person has to pass Gatekeeper or SmartScreen once. After each update an unsigned Koda on a Mac asks for its keychain entry again.                         |
| The domain of the OAuth document and the apps at the vendors                                     | A sign-in that needs one says that it is not available. A key or a token of the person works.                                                                                                                  |
| Keys of the providers                                                                            | The conversation of checklist item M17 and `pnpm test:smoke` have not run. No test called a vendor.                                                                                                            |
| The [manual checklist](../../testing/manual-checklist.md) on real machines                       | Twelve of its items block a public release.                                                                                                                                                                    |
| `node-forge` 1.5.0                                                                               | The lockfile takes a version only after it has been out for a while, and this one is old enough on 3 January 2027. Then `pnpm audit:prod` ends with 0 and joins the job `check`. Until then it is run by hand. |

## Not verified, and why

- **A real update from one version to the next in the packaged app.** Each part has tests with a local server and a test key:
  the feed, the download, the copy of the data, the way back. The dialogs of the systems, Squirrel on macOS, NSIS on Windows and the
  feed on GitHub need a signed release (checklist M3 and M4).
- **The release workflows.** `release.yml`, `rollout.yml`, `integrations.yml` and `pages.yml` have never run. Their steps were run with
  fixtures, up to the upload.
- **Vendors.** Every model, forge, chat service and MCP server in the tests was local. Real answers can differ.
- **Desks of people.** The input drivers, the tray, the notifications, the keychain and the wake timers ran on hosted runners only.
  No screen reader was used by a person who needs one.
- **Budgets of speed on the reference machines.** The hosted runners share their computer, so their times prove nothing about a
  budget. 13 of the 49 values that `pnpm perf` takes there are over their limit, among them the start, the end and the memory
  ([measurements](measurements.md)). L01 AC 19, a Core that is ready within 400 ms, has its test and misses its number there.
- **Crash reports.** They were sent to local receivers, not to a GlitchTip or a Sentry (checklist M22).
- **Three complete runs in a row.** The plan asked for them here. One ran here, and the hosted jobs ran the same tests twice on each
  system.
- **Tests that pass at the second try on a busy machine.** The second start of the app by a link on macOS, the install of the browser
  from the settings and the reports of a crash on Ubuntu did so in the last runs. The cause of the last one is corrected.
- **The packaged files, read by hand on Linux only.** See the review below.
- **A full disk** at each step of a restore, an import and a way back.

## Limits that were chosen

- A command of an agent runs without a sandbox on Windows. Koda asks more there (L09 §5.10).
- Ubuntu 24.04 and later need one setting, or the profile that the `deb` brings ([sandbox on Linux](../../linux-sandbox.md)).
- A window that is behind can still answer an old question again, and the draft of a review lives in the memory of its window.
- Several turns of agent CLIs at once can pass a budget together, because a CLI tells its cost at the end.
- Macs with Intel have no local search by meaning, and Windows on ARM neither.
- An agent that works alone on a host does not search by meaning there. BSD is no host.
- A Core on a host takes 135 to 162 MB there. The AppImage has about 196 MB of the 200 that it may have.
- A version that is ready is installed although its release was stopped afterwards.
- After an update without a migration there is no "Go back" button, because there is no older data to go back to. The older
  package opens the same data.
- On a host, a shell line that walks a folder asks below full access. In full access `cp .env copy.txt` asks nothing.
- One advisory is excepted until 30 March 2027: GHSA-mrhx-c7xc-m3w5, in the copy of Zod inside `@anthropic-ai/sandbox-runtime`.

The complete lists are in the review records and in the [decision log](../../spec/logic/RECONCILIATION.md).
