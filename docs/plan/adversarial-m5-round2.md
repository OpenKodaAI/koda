# M5 adversarial review, round 2

The review covered the **1,025 changed files** between the M4 boundary
`3a4da74e` and `0ab3f7f2`. The staged comparison and the production snapshot
matched byte for byte. The four reviews covered lifecycle, account data,
policy and user-visible behavior. Four other readers reproduced the suspected
defects on the same revision. M4 has no equivalent Core MCP subsystem.
A red case below means a failing assertion on the M5 target. Each row also
identifies the subsequent change and a test to repeat.

| Severity | Confirmed in this round | Corrections                    |
| -------- | ----------------------: | ------------------------------ |
| Blocker  |                       0 | None required in this round    |
| Major    |                       7 | H6, H7, H9, H11, H12, H13, H14 |
| Minor    |                       2 | H8, H10                        |

H10 counts as one timing defect with two distinct boundaries. The two
platform-specific test investigations are separate from these nine product
findings. [Round one](adversarial-m5-round1.md) describes the limits of the
recovered evidence. Reserve the last round for blockers.

## Accounts and policy

| ID  | Failure on the target                                                                                                                                                                                                                                                        | Change and replay                                                                                                                                                                                                                                                                                                                                                         |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| H6  | The selected account's peer failed twice with a timeout and once with an unreachable endpoint. All three sends ran, but no pending or failed activity appeared and the account stayed connected. The SDK wrapper had also replaced the network cause with `mcp.not_running`. | `4bc65065`, R2280. Include acquisition in activity and retain the catalogued network cause. Check the pre-cancelled control, activity counts and the account after each failure in [composed calls](../../src/core/api/compose/m5-call-health.test.ts) and [HTTP](../../src/core/mcp/protocol/http.test.ts).                                                              |
| H7  | A result with `isError` reached the caller and counted as failed in activity. It advanced the last successful use by one second. An idle-eligible account would then compute a later check time.                                                                             | `dc755b75`, R2281. Use the same success predicate for activity and usage. The [composed regression](../../src/core/api/compose/m5-call-health.test.ts) checks the stored timestamp. The observation concerns the timestamp. OAuth rotation follows its own schedule.                                                                                                      |
| H8  | Two failed checks, successful token replacement at the same clock tick and one more timeout put the new connection in the error state. A failed replacement correctly kept the prior count.                                                                                  | `c998f30c`, R2282. Scope the count to the connection lifetime. The [account test](../../src/core/integrations/accounts/health.test.ts) reproduces this independently of H6. The first composed OAuth probe failed during acquisition before it could test replacement. Retest that [composed path](../../src/core/api/compose/m5-call-health.test.ts) after both changes. |
| H11 | Enabling a missing Slack scope after restore replaced the detached reason. The next account check tried to parse absent credentials and raised a schema error. The test observed entry into the probe and makes no assertion about external traffic.                         | `c1edb42f`, R2272. Preserve the detached reason while retaining the account in the reconsent result. The [restore case](../../src/core/api/compose/m5-ownership-health.test.ts) uses the production sanitizer. [Scope policy](../../src/core/integrations/policy/scopes.test.ts) also checks connected accounts.                                                          |

The account activity and reconnect changes passed 182 tests across 32 files
with the two local measurements enabled. The separate restore change passed
20 focused tests. The HTTP peer, account and provider data were local fixtures.

## Launch and discovery

| ID  | Failure on the target                                                                                                                                                                       | Change and replay                                                                                                                                                                                                                                                                                                                               |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| H9  | A child closed its output during the first tool list but remained alive. The application emitted a second start notice before a real recovery. The red test stopped at that assertion.      | `ad02e968`, R2290. Observe the peer when the connection opens. Check the missing extra event, child exit, one retry and recovered tool in [transport loss](../../src/core/api/compose/m5-transport-loss.test.ts).                                                                                                                               |
| H10 | A cached package still started at 30,000 ms. Separately, 29,999 ms of handshake followed by 14,999 ms of discovery failed initialization. At 15,000 ms the list reported the wrong timeout. | `f27c3996` and `ad02e968`, R2291 and R2292. Use the verified first start and release the initialization timer at the handshake. See [package launch](../../src/core/api/compose/m5-managed-runtime.test.ts), [discovery](../../src/core/api/compose/m5-transport-loss.test.ts) and [timer cleanup](../../src/core/mcp/launch/lifetime.test.ts). |

The launch selection passed 152 tests with three skips. The additional
package selection passed nine tests. The tests advance the injected clock.
The boundaries describe the configured time limits, not measured start speed.

## Drafts, resources and mounted apps

| ID  | Failure on the target                                                                                                                                                                                                                                                                       | Change and replay                                                                                                                                                                                                                                                                                                                                                                                                             |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| H12 | The attachment menu had no MCP entry. The empty-server component control alone could have been conditional. A separate caller search found no renderer consumer for the four prompt and resource procedures. The browser run with an active simulator also failed at the missing menu item. | `e97f1b4e`, R2301. [Choose a server](../../src/renderer/src/features/chat/components/composer/McpDraft.tsx) in the current chat. [Component checks](../../src/renderer/src/features/chat/components/composer/McpDraft.test.tsx) cover edits, cancellation, switching sessions, attachment limits and explicit submission. [Browser preview](../../e2e/mcp-draft.spec.ts) keeps the inserted text and attachment in the draft. |
| H13 | After stopping a server with the conversation open, the widget remained mounted in Electron. Both component targets retained the iframe after simulated revocation. These observations demonstrate stale display. The Core still denied stale actions.                                      | `7ca546bc`, R2273, [ADR 0133](../adr/0133-mounted-mcp-apps.md). Observe the step and blob in the current client. [Electron](../../e2e/electron/mcp-app.electron.ts) verifies that the widget disappears and the text survives without a reload. [Component checks](../../src/renderer/src/features/chat/components/blocks/mcp/McpAppBlock.test.tsx) keep the document during a positive refresh.                              |
| H14 | The simulator returned inline content for a resource requested with a session. It omitted the pending upload for the 16-byte fixture.                                                                                                                                                       | `cfe3c13c`, R2300. [Both contract legs](../../test/contract/m5-servers.ts) check the receipt, blob bytes, cancellation and an invalid session. The [real peer](../../test/contract/m5-peer.ts) also checks the previous inline behavior without a session.                                                                                                                                                                    |

The first H13 implementation exposed two additional timing cases. A reply
already in flight could retain access after a feed change. All seven topics
reproduced the stale reply. After a port change the cache also kept a
completed result with an active or released subscription. The [cache
checks](../../src/renderer/src/services/data/context.test.ts) now cover both
cases. The focused selection passed 73 tests. An earlier component assertion
looked at a counter that did not see calls intercepted by the fixture. The
corrected test observes the actual query and checks its argument.

The draft and resource selection passed 63 tests and all 13 connection
contract cases. At `0ab3f7f2` the [desktop draft test](../../e2e/electron/mcp-draft.electron.ts)
confirmed that the SDK server listed the prompt before the test failed on
the absent menu item. At `0550443f`, R2302, the same chat retained one
pending upload and no new messages until Send. The edited text and the
attachment then belonged to the user message. Reloading the conversation
preserved the 13-byte report. The temporary database had one attachment
reference and zero pending uploads or upload references.

The targeted run passed one Chromium case and 6 Electron cases. Chromium
used simulated data. Electron used a temporary profile, the real local
Core, an SDK fixture and a local model fixture. These checks leave the
paired device path for M10.

## Other hypotheses and checks

1. Changing the recommendation does not silently choose a different saved
   method. The catalogue rejects stale indexes, the account fixture preserves
   its method and the connection dialog permits another reviewed choice.
2. The session inventory observes one committed snapshot across a concurrent
   withdrawal and load. The timing probes were separate from the correctness run.
3. A different agent, account, peer or rewound message cannot supply a widget
   action. That authorization control does not prevent the display issue in H13.
4. An explicit directory reset restores the default. A stale editor cannot
   write over a newer configuration.
5. A typed refusal counts as an answer. The [matrix](m5-contract-evidence.md)
   reports successful validation separately so a rejected call cannot inflate
   the count of successful outputs.

The review traced 40 guard-like changes in 20 files, checked the migration
registry and distinguished four synthetic test inputs from production data.
The existing lint exception preserves control-character handling during schema
conversion. The native check repeated eight suites after a nested execution
restriction. All 34 affected test names passed, within 88 passes and three
skips. A static import path to a test provided no branch coverage credit.
The offline catalogue covered 39 records with no reported failure. The gallery
correctly marked the absence of an MCP block in its example conversation.

See [integration history](m5-reports/integration-history.md) for the full
checks, platform evidence and independent Windows fixture investigations.
See [acceptance evidence](m5-acceptance-evidence.md) for the difference between
a named test, an executed case and a later producer.
