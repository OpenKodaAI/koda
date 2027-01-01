# External sessions

## Composition

Use `buildExternalDelivery(engineRuns.runs, signing, registry)` from
`src/core/api/compose/m5-external`. Import `ExternalAuthority` and
`ExternalDelivery` from `src/core/engine`. This is a Core-only producer port.
Only a vendor-authenticated update or verified automation payload reaches it.

1. Verify the source and sender outside the writer. The registry's synchronous
   `resolve(input)` checks the active pairing, bound agent and runtime eligibility
   at delivery time. Return `{agentId, owner, allowed}`. A null result means an
   authenticated chat update from an unpaired sender. Never trust a display name
   or message text for identity. The adapter checks the effective covered audience.
2. Call `deliver({kind: 'bridge', accountId, chatId, senderId, senderName, group,
deliveryId, text})` or `deliver({kind: 'automation', automationId, deliveryId,
text, threadId})`. Omit the optional webhook thread id when absent. An optional
   conversation id asserts an existing match. The producer supplies the vendor
   message id or event id for deduplication. Only `queued` denotes new work.
   A `duplicate` carries the original ids. A `dropped` result gives a reason for
   the producer's counters. A rejected binding grants no access.
3. Call `disconnect(accountId, tx)` in the account removal transaction after
   stopping dispatch. SQL cascades clear the stored buffer on deletion. The hook
   also discards pending in-memory windows after commit.

## Verification

The initial `m5ses-red` run reproduced the unguarded desktop steer and missing
delivery port. The composition test captures production factory return values,
uses a temporary database, a passphrase vault, a signed audience update, a
real file upload, an indexed knowledge document and the local provider fixture.
It inspects actual prompts and tool definitions. The first implementation
passed eight cases but retained expired rows while idle (`m5ses-check1`).
The clock now purges stale windows during idle periods and at startup.

The final `m5ses-all1` run passed 323 tests across 32 files, covering L06
AC 54 and 59, the engine side of L16 AC 35, scheduling, recovery, history
and context assembly. The same run passed Core type checking, ESLint and
a complexity ceiling of 15 for the new production modules. The migration
suite passed all 130 cases in `m5-session8-q2`. The storage regression run
`m5ses-storage1` passed all ten cases.

## Limits

The M7 producer owns protocol authentication, pairing codes, rates, drop
counters, reply sending, inbound vendor media and integration with event
cursors. This port accepts text only. A restart drops any pending optional
group window. A changed owner or agent cannot reuse the old conversation.
This slice does not verify a live vendor or CLI runtime.
