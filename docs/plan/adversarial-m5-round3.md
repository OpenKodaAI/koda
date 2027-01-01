# M5 final review, round 3

At `87103ff7`, the four reviewers identified **no release blocker**.
The [nine corrections from round two](adversarial-m5-round2.md) passed
their independent reproductions. This uses the last review round.
The [first round](adversarial-m5-round1.md) retains its recovered cases and
the limits on the original severity counts.

## What changed in the reproductions

The comparison used `0ab3f7f2` and `87103ff7`. All 87 changed paths matched
the latter commit in a separate checkout. The eight supplementary test files
had identical contents on both sides. The same commands reached the marked
assertions. Twelve cases failed and one control passed before integration.
All thirteen passed after integration. One case can check several related
effects, and two cases can check one finding on different transports.

| Findings | Observed behavior                                                                                                                                                                           | Maintained evidence                                                                                                                                                              |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| H6, H7   | A failed connection creates failed activity for the selected account. A tool error does not advance the last successful use. Cancellation has its own control.                              | [Composed calls](../../src/core/api/compose/m5-call-health.test.ts)                                                                                                              |
| H8       | Successful replacement clears the failure count even at the same clock tick. Rejected replacement retains the prior count. The isolated token case reached the assertion on both revisions. | [Account health](../../src/core/integrations/accounts/health.test.ts)                                                                                                            |
| H9       | Losing the peer during discovery prevents a start notification. The old process exits and exactly one retry starts. Explicit stop wins.                                                     | [Transport loss](../../src/core/api/compose/m5-transport-loss.test.ts) and [stop](../../src/core/mcp/launch/lifetime.test.ts)                                                    |
| H10      | A fresh package can use the longer handshake. Reuse reaches its deadline at 30 seconds. After a 29,999 ms handshake, discovery has 15 seconds of its own.                                   | [Package reuse](../../src/core/api/compose/m5-managed-runtime.test.ts) and [discovery](../../src/core/api/compose/m5-transport-loss.test.ts)                                     |
| H11      | A scope edit can request consent after restore. The next check still returns the detached account.                                                                                          | [Restore](../../src/core/api/compose/m5-ownership-health.test.ts)                                                                                                                |
| H12      | The chat menu opens with no available server. A live server supplies editable text and a removable resource. Only Send writes the message. A changed session releases late uploads.         | [Composer](../../src/renderer/src/features/chat/components/composer/McpDraft.test.tsx) and [Electron](../../e2e/electron/mcp-draft.electron.ts)                                  |
| H13      | Both simulated clients drop the stale document. A real desktop stop cancels the outstanding approval, removes the document and leaves the text intact.                                      | [Client](../../src/core/api/compose/m5-app-client.test.ts), [cache](../../src/renderer/src/services/data/context.test.ts) and [Electron](../../e2e/electron/mcp-app.electron.ts) |
| H14      | The simulator returns a pending upload and the original bytes for a session. An inline read still works without a session.                                                                  | [Connection contracts](../../test/contract/m5-servers.ts)                                                                                                                        |

## Earlier corrections and limits

The four reviews followed account state through acquisition and reconnection,
launch through installation and shutdown, permission changes through the current
client and chat through editing and submission. The reviews also checked the
[earlier correction groups](adversarial-m5-round1.md#recovered-cases) and
the two [desktop timing fixtures](m5-reports/integration-history.md).
A delayed event or model turn had reproduced each fixture failure locally.
The [next Windows job](https://github.com/ryan-mf-eloy/koda/actions/runs/50091336106/job/154438019588)
passed all five artifact and seven proposal cases. The original hosted
timings remain unknown.

Under isolation, 96 tests passed in 17 selected files. A broader run passed
2,419 cases and reported 13 failures. Eleven identified an unavailable nested
sandbox. Two S8 cases did not see the awaited approval. A native macOS rerun
passed all 13 exact names within 137 passes in 21 files, with one Windows-only
skip. Forty contract suites required a built CLI. The separate [contract
run](m5-contract-evidence.md) uses one. The test sets overlap.

The three desktop checks ran with an SDK server and a local provider fixture.
Before sending, the database held a pending upload and no attachment. After
reloading it held one attachment, no pending upload and the same 13 bytes.
A paired device, a live vendor login and expiry without a feed event were
outside the desktop scenario. The separate [exit record](m5-reports/exit.md)
includes the Linux desktop controls and the platform results.
