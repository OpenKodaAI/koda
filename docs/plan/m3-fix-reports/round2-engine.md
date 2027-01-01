# M3 round 2 follow-up — engine and context

The [review](../adversarial-m3-round2-engine-renderer.md) assigned ten new issues to this
series. The five renderer issues are N6, N10, N11, N12 and N15. This report covers the engine
changes and the incomplete first-round findings that they address. Only the final blocker
review can close the review gate.

## Reproduction and verification

The same recovered regression tests ran on the pre-engine tree at `18989a95` and on the
integrated engine. The earlier tree failed 18 of 19 tests. The integrated selection included two
additional cases and passed 21 of 21. Its composed tests use the scheduler, SQLite, command
handlers and the tool pipeline together. A successful run with just a replacement port would not
establish that a restarted Core honors the same transition.

| Finding        | Failure and repair                                                                                                                                                                                      | Evidence                                                                                                      |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| N1, engine 7   | Answering during a pause left the first call parked indefinitely. Each call now waits for admission, including the next one in the same batch.                                                          | `e0718061`, `runner-adversarial.test.ts`                                                                      |
| N2             | A rehydrated call outlived Stop. The recovery driver keeps an abort controller for each run.                                                                                                            | `de48517a`, `recovery.test.ts`                                                                                |
| N3             | A second model call started while a replay was still in flight. Both ordinary and restarted drives wait for settlement, including another unknown outcome.                                              | `e35aa53c`, `e3ddf37f`, `recovery.test.ts`                                                                    |
| N4, engine 5   | Invisible conditions retried in a tight loop. The tests simulate eight hours of downtime and bound the probes and transcript growth. A visible block clears on recovery.                                | `179d0c54`, `5ab0316d`, `230285ac`, `769460dd`                                                                |
| N5, engine 5   | A suspended clock or restart lost a budget reset. Recheck both limits and actual civil dates. Reconcile the current day on wake.                                                                        | `1d8452dc`, `79c9af3a`                                                                                        |
| N7, engine 4   | Steering a pending input lost elapsed time. Secure forms and input rows now close together on Stop, steer, expiry or recovery.                                                                          | `88bfa2d6`, `4d23546b`, `6b17ddd1`                                                                            |
| N8             | Every fresh drive granted steps. Preserve the approved limit reason across a retry and resume.                                                                                                          | `4b984a78`                                                                                                    |
| N9             | Losing running state dropped the pending hosts. Two regressions failed before the change. The composed test pauses during a sandboxed tool step and checks two hosts, including a repeated destination. | `50769d29`                                                                                                    |
| N13, context 2 | A second ledger exception masked the provider error. Five tests failed before preserving the reset time, usage uncertainty and original failure.                                                        | `94110f11`, `c3adad25`                                                                                        |
| N14, context 5 | A later failure or a crash could lose an earlier result. Tests inject transaction failures and check cutoffs, visibility changes, multiple model steps, cards and UTF-8 truncation.                     | `46994a4d`, `8fcfd835`, `396260f1`, `70e7be5d`, `625047fb`, [ADR 0012](../../adr/0012-tool-result-history.md) |

## Integration

- Eight external Retry recovery cases failed before `5f66a46e`. L06 AC 64 and 70 now exercise
  the composed Core with a scripted send. The pending marker records only the run ID. The grant
  cannot survive a restart. See [ADR 0011](../../adr/0011-external-retry-recovery.md).
- Native routing and the earlier hold policy initially failed five integration tests. A distinct test
  then reproduced an early credential retest that still waited for the dwell. All 66 selected
  routing, hold and adversarial tests passed after `769460dd`. See R187–R190 and ADRs 0010 and 0013.
- The contract runner lost an ephemeral port on CI. It now uses the OS-assigned port and a
  child-specific readiness check. The integrated contract run passed 195 cases with 30 skips
  before mock integration. The optional real-provider smoke still needs a secure credential.
- The shell can return zero from a termination trap. A separate test reproduced a closed pipe
  that could strand the next command. These reproducible failures have independent tests.
  A local macOS run does not establish the cause of a Linux-only failure.
- Restore and import use the local anchor through the handoff. Tests simulate the Keychain.
  Native Keychain access and same-machine restore remain assigned to M11.
