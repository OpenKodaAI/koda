# M6 platform checks

## Hosted checks at `c782923eebfb`

All four [jobs](https://github.com/ryan-mf-eloy/koda/actions/runs/50260730430) passed. The platform rows count the web and Node
projects. The contract row counts the combined Core and simulator run. Its
separate simulator run passed 215 tests and skipped 198.

| Job                                                                                        | Passed | Skipped | Real sandbox |
| ------------------------------------------------------------------------------------------ | -----: | ------: | ------------ |
| [Ubuntu](https://github.com/ryan-mf-eloy/koda/actions/runs/50260730430/job/155018450131)   |  8,618 |      36 | Active       |
| [macOS](https://github.com/ryan-mf-eloy/koda/actions/runs/50260730430/job/155018450050)    |  8,608 |      46 | Active       |
| [Windows](https://github.com/ryan-mf-eloy/koda/actions/runs/50260730430/job/155018449626)  |  8,467 |     185 | Skipped      |
| [Contract](https://github.com/ryan-mf-eloy/koda/actions/runs/50260730430/job/155018449884) |    408 |       5 | —            |

The sandbox step reported active confinement on Linux and macOS. Windows
skipped the step. On Microsoft Windows Server 2025, build 26100, the following suites ran
without skips.

- The [PTY host](../../../src/core/host/pty.test.ts) passed 4 tests. The [server](../../../src/core/host/pty-server.ts)
  requests ConPTY. The real process reported its resized dimensions,
  drained its output, exited and left a screen snapshot.
- The [worktree suite](../../../src/core/code/projects/worktrees.test.ts) passed 14 tests. The [Windows directory link](../../../src/core/code/projects/scripts.ts)
  resolved to the expected source directory.
- The [attachment suite](../../../src/core/api/compose/m6-runtime-files-attachments.test.ts) passed 18 tests, including the
  junction case.

## Contract runner and Linux sandbox

At [`90dcde2a`](https://github.com/ryan-mf-eloy/koda/commit/90dcde2a9a302c474283ff2d308e74f43086fdaa3f3ceca686491ce9a6447c8e), the
[contract job](https://github.com/ryan-mf-eloy/koda/actions/runs/50252650585/job/154991550390)
passed 408 cases and skipped five in the combined run. The shell job and
recovery guards skipped three and one cases respectively when the local
sandbox was inactive. The PWA bundle was absent. The separate mock run
passed 215 cases and skipped 198.

In a separate Linux ARM64 guest at the same commit, the sandbox prerequisite
probe passed. With the sandbox required and one worker, the four files passed
49 of 49 cases. This run exercised all four cases that required a sandbox.
It did not exercise the PWA bundle or change the counts of the hosted run.

| File                                                       | Passed |
| ---------------------------------------------------------- | -----: |
| [Questions](../../../test/contract/m3-answers.contract.ts) |     14 |
| [History](../../../test/contract/m3-history.contract.ts)   |     16 |
| [Jobs](../../../test/contract/m3-shell-jobs.contract.ts)   |     10 |
| [Recovery](../../../test/contract/m3-recovery.contract.ts) |      9 |

```sh
CI=1 KODA_REQUIRE_SANDBOX=1 VITEST_MAX_WORKERS=1 pnpm test:contract:real \
  --maxWorkers=1 --reporter=verbose test/contract/m3-history.contract.ts \
  test/contract/m3-answers.contract.ts test/contract/m3-recovery.contract.ts \
  test/contract/m3-shell-jobs.contract.ts
```

## Integrated Linux desktop

The Linux ARM64 guest used the Git archive of [`c86d1053987c`](https://github.com/ryan-mf-eloy/koda/commit/c86d1053987c26caf9c8b7d0aea688ccf0125183639b56036790a6fb35a964d5),
Node 24.24.0 and pnpm 10.28.0. The manifest, lockfile and PTY helper
were unchanged from the installed dependencies. With one worker and no
retries, `xvfb-run -a pnpm e2e:electron` passed 59 of 60 cases. The opt-in
[project measurement](../../../e2e/electron/code-panel.electron.ts) was
skipped. Its separate results appear in [measurements](measurements.md).
The active panel followed a same-length edit and removed the diff after
reversion. The [terminal session](../../../e2e/electron/terminals.electron.ts)
and [keyboard](../../../e2e/electron/terminal-input.electron.ts) cases
passed across a renderer reload.

The same guest then ran the four contract suites listed above plus
[renderer numbers](../../../test/contract/m3-renderer-numbers.contract.ts).
With `KODA_REQUIRE_SANDBOX=1` and one worker, all 56 passed. The added
suite contributed 7 cases, including live output from the real Core
while a command was running. The guest supplied its own sandbox. No hosted
or production credentials were required.

## Production and test capabilities

The [production build](https://github.com/ryan-mf-eloy/koda/commit/c86d1053987c26caf9c8b7d0aea688ccf0125183639b56036790a6fb35a964d5) at
`c86d1053987c` advertised exactly 446 versioned procedures through
`system.hello`, including all 88 M6 paths. The test build advertised 449.
Only `test.crash`, `test.fakeModel.calls` and `test.fakeModel.load`
were added. Both returned an empty terminal list for a fresh workspace.

For each build, the [headless harness](../../../test/contract/headless-scenario.ts)
started the built CLI on a temporary data directory and the client compared
the full sorted list with [contract metadata](../../../src/contracts/rpc/meta.ts).
The production comparison excluded the three test paths. The same check
included them after rebuilding with `--mode test`. The process had only a
loopback interface in an isolated Linux ARM64 environment. The
[packaging check](../../../scripts/release-bundle.ts) accepted the output
of `pnpm build` and rejected the marked main, preload and renderer bundles.
These checks cover discovery and the build guard. The [contract matrix](../m6-contract-evidence.md)
reports individual calls separately.

In a separate check on the same revision, the [browser simulator](../../../test/contract/transport.ts)
started with an empty seed and live activity disabled. The real `HelloSchema`
validated the simulator's `system.hello` result. The full sorted capability list
also matched the versioned inventory with the test flag off (446) and on
(449), including 88 M6 paths in each run. The three test-only procedures
were absent from active metadata when the flag was off. This was a direct
simulator check in the isolated guest, without a desktop or a vendor login.
