# Logic phase handoff (2027-01-01)

## State of the working branch

M0 through M11 have passed their gates (12/12). M9 and M10 share the [exit record](m10-reports/exit.md), and the
[delivery report](m11-reports/delivery.md) closes M11 and the phase. Both use
[`e2cabab8`](https://github.com/ryan-mf-eloy/koda/actions/runs/53086378130), the last revision with code. Resume from the latest
published commit of `claude/wizardly-archimedes-6qmdw3`, and confirm its latest workflow first.

- 1,359 of 1,361 criteria have a test with their name, two are on the
  [manual checklist](../testing/manual-checklist.md) and none is missing.
- The contract is 0.12.0 with 639 production procedures and three test hooks. The renderer has 32 of the 32 store rows.
- [M9](adversarial-m9.md), [M10](adversarial-m10.md) and [M11](adversarial-m11.md) have used their rounds of review. Every
  finding is corrected, and no blocker is open.
- The hosted jobs grew from four to 33. They run a host over SSH on Linux, Alpine and Windows Server 2025, build the
  bundles and the helpers of every system, and start the packaged app on six. A new push cancels them, and Windows needs
  about 90 minutes.

## What comes next

1. **From 3 January 2027, 18:30 UTC:** raise `node-forge` to 1.5.0 in `pnpm.overrides`, run `pnpm audit:prod`, and put
   it into the job `check`. The lockfile refuses versions that are younger than its limit before that.
2. **The owner's part:** the release key, the accounts for signatures, the domain of the OAuth document, keys of
   providers, and the checklist on real machines ([list](m11-work-breakdown.md#6-what-only-the-owner-can-provide)).
3. **Budgets of speed that are missed** on the hosted runner and in the container
   ([measurements](m11-reports/measurements.md)). They need the reference machines before anyone tunes for them.

A few facts that cost time and are easy to forget:

- The image `ubuntu-latest` is Ubuntu 26.04, whose core utilities are written anew: `cat` and `head`
  write each piece at once, `dd` waits for a full block, and two programs that call `mkdir` for one
  folder can both be told that they made it.
- `/bin/sh` of macOS is bash 3.2, and a socket name there has at most 103 bytes.
- A login over SSH with a key is a network logon for Windows. Only an administrator may ask WMI or CIM
  in it, so nothing on a Windows host may depend on them.
- The cache of pnpm has one key for all versions of Ubuntu and carries compiled modules.
- The headless shell of Chromium says that notifications are denied, whatever a test grants. The tests of the
  phone use the whole Chromium.
- A test that starts a Core takes the platform from `process.platform`. A Core on macOS that is told `linux` finds no
  sandbox and refuses each command.

Before reserving numbers, check the decision log, the current migrations and the outstanding
branches.

## Change of computer

The work moved from a Mac to a hosted Linux container on 2026-12-29. The branch, its history and the
documents came along. The following stayed on the Mac and was not recovered:

- the text of the original mission and the last long-form plan,
- the evidence folder with logs of the M6 checks, so a number without a link to CI or to a file in
  this repository cannot be verified again,
- the notes of the first attempt at round two, replaced by a complete second reading,
- 112 work trees. Every change they held that was reported as finished is in the branch.

The mission was reconstructed from the [phase plan](logic-phase.pt-BR.md), this file, the exit
records and the logic chapters: finish M6 to M11, with every acceptance criterion tested or
listed with its reason, all 32 stores on Core data, no unimplemented production procedure and no open
blocker. The owner confirmed the reconstruction and the branch.

A Linux container needs these before `pnpm check` says anything about the code. Each one caused
failures at first that looked like defects:

- Git 2.44 or newer, because older versions cannot stash in a SHA-256 repository,
- `ssh`, `bwrap` and `socat` on the path, with user namespaces allowed,
- Node outside the home folder, so that a confined command can execute it,
- an environment without the variables of an agent session or a proxy, `CI=1`, and
  `KODA_REQUIRE_SANDBOX=1` to turn a skipped sandbox into a failure.

## M5 baseline

- [Contract 0.6.0](m5-contract-evidence.md) has 358 production procedures.
  Both legs observed all 361 test paths, including three test hooks.
  In production, 302 had a validated output or stream frame on both,
  33 on the simulator alone and 23 had typed refusals on both.
- The [renderer](m5-reports/renderer-coverage.md) accounts for 24/32 stores.
  The 14 UI or device rows are included. There are 43 active resource hook
  calls. Of 55 legacy service calls, three already route to the Core.
- [Criterion evidence](m5-acceptance-evidence.md) covers 91 of the 96 M5
  assignments by name. Globally there are 704 tested identifiers of 1,360,
  two checklist entries and no accepted deferrals. Of the 654 remaining,
  107 are assigned to M6, 208 to M7, 33 to M8, 46 to M9, 207 to M10 and
  53 to M11. The [assignment table](m5-acceptance-evidence.md#primary-assignments-after-m5)
  is independent of the overlapping chapter totals. The remaining verification
  lines belong to M6 (9), M8 (4) and M10 (15).
- The [first review](adversarial-m5-round1.md) preserves the limits of the
  recovered evidence. The [second review](adversarial-m5-round2.md) found
  seven major and two minor issues. The [last review](adversarial-m5-round3.md)
  verified the corrections, with no blocker left. All three rounds are used.
  See the [integration history](m5-reports/integration-history.md) for older
  checks, including the missing historical per-merge logs.
- [All 71 verification entries](../testing/verify-log.md#m5) have a disposition.
  [Public metadata](../research/integrations/verification.md) matched the
  39 account records and six required paths on December 17. No release data
  was published. Owner metadata, issuer registration, deployment, scheduling
  and [authenticated operations](../testing/manual-checklist.md#integration-checks-with-authorized-accounts)
  are external. Do not infer account access from a public result.
- [The 500-tool session](m5-reports/list-performance.md#integrated-measurement-at-c7819362) took 9.296 ms on
  the first request and 6.094 ms at p95. The [catalogue factory](m5-reports/list-performance.md)
  exceeded 5 ms in three of twelve processes. Retest both budgets in M11.
- In Linux desktop work, [check the sandbox and image binding](m5-reports/exit.md#linux-desktop-prerequisites)
  before running the suite. A previous incremental installation silently
  lacked the Linux Electron codec. Recheck the files in the signed build.

## M4 baseline

Keep the [M4 gate](m4-work-breakdown.md#52-exit-gate), [case index](m4-acceptance-evidence.md)
and [four-job CI result for `ce10d4ab`](https://github.com/ryan-mf-eloy/koda/actions/runs/49869367225)
together. The [documentation commit `3a4da74e`](https://github.com/ryan-mf-eloy/koda/actions/runs/49875639308)
also passed all four jobs. Ubuntu passed 149 browser and 49 Electron tests.
The sandbox probe reported active on Ubuntu and macOS. Windows skipped it.

- The 0.5.0 test contract serves 306/306 paths on each side. Three exist only in
  test builds. Of the 303 production paths, 265 returned validated data on both
  sides. The remaining 38 have a typed refusal on at least one side. Both earlier
  storage gaps have composed handlers. Keep the headless and desktop evidence separate.
- The L30 total is 23/32, counting 14 UI or device stores. The remaining rows are
  M5 (17), M6 (14, 15, 29), M7 (11, 16, 25, 27) and M8 (19). The textual
  `useResource` baseline is 50. There are 49 calls in 38 files and one example
  in a comment. M5 owns six `integrations.list` and two `integrations.mcpServers`
  reads across the store, editor, settings and profile views.
- `pnpm spec:coverage --report` lists 610 of 1,360 named criteria, including
  all 186 assigned to M4 and the simulated PWA case L30 AC 27. L23 AC 22 and
  L29 AC 24 are manual. The remaining 748 have primary owners. M5 has 96, M6
  has 105, M7 has 208, M8 has 33, M9 has 46, M10 has 206 and M11 has 54.
  The 99 outstanding verification references split into M5 (71), M6 (9),
  M8 (4) and M10 (15). Preserve already named variants in later real transports.
- Start new decisions at R553. R243–R552 contain 297 distinct decisions with
  13 unused numbers. ADRs 0028–0053 and ten M4 migrations are integrated.
  The last migration starts with `20261222000900`. Keep its checksum intact.

### M5 entry conditions at the M4 boundary

Use L15, L16 and the [carry-over list](m4-work-breakdown.md#53-later-producers-and-retests).
Replace the synthetic knowledge account in the composition with real account
selection, revocation, reconnect and agent grants. Preserve R548 when testing
a changed folder or a cursorless sync. Repeat the frame checks with an actual
MCP App. Verify vendor claims with public evidence before promising an auth path.
The owner supplies the OAuth metadata domain. Leave its configuration unset until
then. Continue with the supported fallback flows. No vendor credentials belong in
source, logs, messages, URLs or renderer data.

### M4 verification and follow-up

- [Round 1](adversarial-m4-round1.md) found 2 blockers, 27 major and 7 minor
  issues. [Round 2](adversarial-m4-round2.md) found 2 blockers, 16 major and 4
  minor issues. [Round 3](adversarial-m4-round3.md) considered blockers only.
  Its single finding concerned repeated charges for an unchanged reader. R546
  fixed it. All 59 findings have corrections. No additional review rounds remain.
- On `ce10d4ab`, three consecutive checks passed 5,994 tests with 17 skips
  each. Formatting, production bundle separation, 149 browser cases and 49
  Electron cases passed. The combined matrix passed 351 tests on macOS and
  Linux with a sandbox. The PWA bundle case belongs to M10. Windows passed
  5,925, macOS 5,994 and Ubuntu 6,004 unit tests in CI. Both Unix runners
  reported a real sandbox run. The CI contract job passed 347 combined cases.
- Keep the [Linux image worker](../adr/0053-linux-image-workers.md) tests.
  The desktop reproduced a Core restart on Ubuntu 26.04. R549–R551 cover
  profile photos, SVG text and inline images. R552 verifies shared Git objects
  once per bounded batch after a timeout in the preceding candidate. The
  [verification log](../testing/verify-log.md#m4) records the measurements.
- M11 owns E5 worker memory, slow write transactions, CPU time spent quoting
  a paid rebuild and packaged image workers. M8 and M11 own the combined B14
  workload. See the [manual checklist](../testing/manual-checklist.md) for
  actual vendor, device and signing requirements. Packet evidence from the
  [frame lab](../testing/frame-isolation.md) is limited to its controlled addresses.

## M3 baseline

- M0–M3 closed (4/12). See [the M3 exit gate](m3-work-breakdown.md#52-exit-gate),
  [the final review](adversarial-m3-round3.md) and [CI for 42aa80b6](https://github.com/ryan-mf-eloy/koda/actions/runs/49726129706).
  At `42aa80b6`, three consecutive local checks each passed 4793 tests with 13 skips.
  Browser tests passed 149 cases, Electron passed 30. All four CI jobs passed.
- On the subsequent [documentation commit `9113e553`](https://github.com/ryan-mf-eloy/koda/actions/runs/49728503366/job/153188720269),
  Ubuntu timed out while waiting for the app window in the setup of the
  held-answer reload test. It did not reach the reload assertion. The
  other three jobs passed. R262 later changed profile selection and startup
  diagnostics. The old log does not establish the cause of the timeout.
  The [same test on `3a4da74e`](https://github.com/ryan-mf-eloy/koda/actions/runs/49875639308/job/153697389045)
  passed in 3.8 seconds.
- The M3 reviews are historical records.
  The first reviews covered the [engine](adversarial-m3-code-engine.md),
  [renderer](adversarial-m3-code-renderer.md), [guardrails](adversarial-m3-code-guardrails.md)
  and [tools](adversarial-m3-code-tools.md). The second reviews paired the
  [engine and renderer](adversarial-m3-round2-engine-renderer.md) and
  [guardrails and tools](adversarial-m3-round2-guardrails-tools.md).
  No additional adversarial rounds remain for M3.
- The patch directories are historical inputs. All four series are applied in order.
  See [the fix reports](m3-fix-reports/). Never apply them again. The original baseline
  `0146a070` passed 4,039 tests with 10 skips and one local time zone failure.
- At that gate the 0.4.0 test contract covered 214/216 paths on each side with
  201 validated successes in common. M4 completed both storage paths. The L30
  baseline was 22/32 and named coverage was 423/1,360. Use the current totals above.

## M3 verification log

The [CI run](https://github.com/ryan-mf-eloy/koda/actions/runs/49726129706) recorded
4,803 tests passed and three skipped on Linux, 4,793 and 13 on macOS, and 4,724 and 81
on Windows. Both POSIX runners reported that the real sandbox ran. The optional
provider smoke was skipped. The Linux browser and Electron steps passed 149 and 30 cases.

- The four CI jobs passed for `947db410`. The optional provider smoke did not run.
- Series 1 of 4 (`tools`) through `d3dcea6b` passed `pnpm typecheck` and `pnpm check` on macOS
  with 4,116 passes and 10 skips. Formatting passed on all 131 changed files. See
  [the tools report](m3-fix-reports/round2-tools.md) and R130–R169. This includes N7–N9, N13–N15
  and N18. The four CI jobs passed for `79a5b8d6`.
- Series 2 of 4 (`guardrails`) through `9611af28` passed `pnpm typecheck` and `pnpm check`
  with 4,365 passes and 11 skips and an active real sandbox on macOS. Formatting passed. The
  real pipeline now audits allow, ask and deny before dispatch. See
  [the guardrails report](m3-fix-reports/round2-guardrails.md), R170–R182 and ADRs 0007–0009.
- The follow-up CI run for `0626ebe2` passed Windows and macOS. Linux ran the sandbox
  suite but failed the running-shell and concurrent-stream checks. The contract listener
  lost a port between discovery and bind. The listener now binds port zero directly.
- Series 3 of 4 (`engine`) through `58f31886` passed `pnpm typecheck` and `pnpm check` on
  macOS with 4,510 passes and 11 skips. Merge `0caad54a` has the identical tree. The real
  contract run during integration passed 195 cases and skipped 30 before mock integration.
  See the [engine report](m3-fix-reports/round2-engine.md), R183–R201 and ADRs 0010–0014.
- Series 4 of 4 (`renderer`) includes all seven patches and the updated contract matrix.
  The previous CI at `c1e03ca9` passed both Windows and macOS. Linux failed the second
  desktop launch. The separate contract job expected live output after a denial. Both
  failures reproduced and passed locally after repair. See
  [the renderer report](m3-fix-reports/round2-renderer.md), ADRs 0015–0022 and R202–R230.
  The macOS check at `8dcf5641` passed 4,750 tests and skipped 13.
- `356131dc` and `5a13b11e` each passed the full check on macOS with 4,754 passes and
  13 skips. R231 covers ignore-file review and R232 covers the shared cost calculator.
- S1, S2, S2a, S3 and S14 ran over the headless test transport. L06 AC 64 and 70
  have composed tests. See R233–R242, the [verification log](../testing/verify-log.md#m3)
  and ADRs 0024–0026. The Windows restore test now observes dispatch before advancing
  the injected clock. It reproduced the original failure with a delayed read.
  The Linux test also exposed stale run counts at quit. See R241 and ADR 0026 for the
  private activity query and fallback. R242 covers approval delivery on close and
  completion of the approved work before the test requests a separate application quit.
  Keep the confirmation and delivery cases separate. The [CPU diagnostic](../testing/verify-log.md#l06-ac-32-cpu-diagnostic)
  had one Linux result above the target. Full B14 timing still needs M8 reporting during ingestion.
- M10 owns the listening
  server case of L01 AC 7 and the SSH variant of L08 AC 13. M11 owns L03 AC 39,
  native path verification, installed protocol delivery,
  CPU and B14, worker offloading, Windows Job Objects and real-machine release checks.
  A real-provider conversation needs a key through the secure form. Never use ordinary chat.
- A confined job can create new Git metadata visible to external programs before
  reconciliation. The instruction review quarantines new content for Koda readers.
  L29 covers restrictive Ubuntu AppArmor policies. Only Linux has the loopback
  exception in `web_fetch`.

## Rules that keep applying

Branch `claude/wizardly-archimedes-6qmdw3` only, no PR unless asked, no force-push. Nothing the owner
asked for may be removed or limited. Honest numbers (unknown is a valid value). Failing test before
each fix. Machine is memory-constrained: at most about four agents, one heavy command at a time.
Use at most four local test workers across the shared queue, including retries
and isolated guests. Keep stricter limits, test coverage and remote CI unchanged.
Replies to the owner in Brazilian Portuguese, with progress in numbers.
