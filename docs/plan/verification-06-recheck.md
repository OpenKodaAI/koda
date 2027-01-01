# Verification 06 — recheck of the `partly` items

Summary: 23 rechecked — 21 closed, 2 partly, 0 open (blockers/majors not closed: automations #6
MAJOR; the other not-closed item is settings-tests-renderer #11, MINOR). No leftover fix
contradicts an adjacent rule except the two cases written up below.

Scope: only the 23 items the twelve `verification-06-*.md` files marked `partly`, read against the
current spec text and the fixer's record. Not a new review.

| Slice #id                   | Severity | Status | Where (current text)                                                                                            | What remains                                                                                                                                                          |
| --------------------------- | -------- | ------ | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| storage-secrets #1          | BLOCKER  | closed | L01 §5.4, §5.10; L02 §2.2 `input_hash`, AC 10; L30 AC 10                                                        | —                                                                                                                                                                     |
| storage-secrets #6          | MAJOR    | closed | L02 §4.4 step 6, §5.8 foreign branch, AC 34; L05 §2.1                                                           | —                                                                                                                                                                     |
| storage-secrets #11         | MAJOR    | closed | L15 §4.4, §5.8; L03 §5.11, AC 45; L15 AC 36                                                                     | —                                                                                                                                                                     |
| code-remote-release #1      | BLOCKER  | closed | L08 §5.12 "Merge drivers", AC 23, AC 42; L20 §4.1, AC 3                                                         | —                                                                                                                                                                     |
| core-runtimes-tools #1      | BLOCKER  | closed | L08 AC 23 ("one case per key", `core.gitProxy` under "Transport keys"); L20 AC 3                                | —                                                                                                                                                                     |
| core-runtimes-tools #9      | MINOR    | closed | L09 §5.18 "Link loss during a call"                                                                             | —                                                                                                                                                                     |
| hosts-b #1                  | BLOCKER  | closed | L24b §2.3 `remote_data_dir_id`, §5.28 step 1, AC 101                                                            | — (see note 1: one path the roll-back test cannot see)                                                                                                                |
| hosts-a #5                  | MAJOR    | closed | L20 PTY bullet (line 891)                                                                                       | —                                                                                                                                                                     |
| hosts-a #8                  | MAJOR    | closed | L24b §5.3 rules 2, 3 and item 7, AC 96; L02 AC 31                                                               | —                                                                                                                                                                     |
| automations #2              | MAJOR    | closed | L18 §5.7.3 step 2 lead, step 3 item 3, step 5; §2.6 `previousObservedAt?`; §5.13.3; §11                         | —                                                                                                                                                                     |
| automations #6              | MAJOR    | partly | L18 §5.12 "Through the vendor" and "No id reported", §5.7.3 step 5 "Echo before the write commits", §2.3, AC 68 | (b) the wait covers only the writing automation, AC 68 asserts depth + 1 for a second one; (c) the no-id window starts at an undefined `at` that the echo can precede |
| agents-data #4              | MAJOR    | closed | L04 §3 `provider.defaults_changed`, §5.8 last paragraph, AC 38                                                  | —                                                                                                                                                                     |
| agents-data #5              | MAJOR    | closed | L09 AC 77                                                                                                       | —                                                                                                                                                                     |
| integrations #2             | MAJOR    | closed | L23 §7 row "Desktop use is full access"                                                                         | —                                                                                                                                                                     |
| integrations #7             | MAJOR    | closed | L15 §4.4, §5.8, AC 36; L03 §5.11, AC 45                                                                         | —                                                                                                                                                                     |
| integrations #8             | MAJOR    | closed | L16 §2.2, §3 `confirmHostGrantRevoked`, §5.7 step 3, §5.11, §6, AC 31                                           | —                                                                                                                                                                     |
| integrations #9             | MAJOR    | closed | L09 §3.1 `approvals.answer` (`clickAt?`), §5.8.3, §11; L23 §5.7, AC 36, §11; L01 §3.6                           | —                                                                                                                                                                     |
| guardrails #4               | MAJOR    | closed | L03 §5.14 `egress_hosts` row; L02 §5.10 sanitize list                                                           | —                                                                                                                                                                     |
| guardrails #13              | MINOR    | closed | L09 §3.2 `approvals.retry`, §4 expired × retry row, §5.8.2 item 6, AC 78; L06 §4.1 row 13                       | —                                                                                                                                                                     |
| sessions #1                 | MAJOR    | closed | L05 §5.2 native "Steering" bullet                                                                               | —                                                                                                                                                                     |
| settings-tests-renderer #11 | MINOR    | partly | L30 §5.1 rules 2 and 4, §11; L28 §5.1; L03 §5.8                                                                 | L03 §5.8 still fixes the dev `connect-src` at `ws://127.0.0.1:7317`, against L30 rule 4's per-server port                                                             |
| tasks-usage #11             | MINOR    | closed | L19 §2.2 `workers.detached`                                                                                     | —                                                                                                                                                                     |
| tasks-usage #15             | MINOR    | closed | L25 §5.2 `host_autonomy_resumed` row                                                                            | —                                                                                                                                                                     |

(The twelve verification files mark 23 items `partly`, not 21: integrations #7 and storage-secrets
#11 are one finding listed in two slices, and code-remote-release #1 and core-runtimes-tools #1 are
two leftovers of one finding. All 23 rows were rechecked.)

## Not closed

### automations #6 [MAJOR] — partly

(a) is closed: §5.12 "Through the vendor" reads as one paragraph, "the event carries the run's
depth plus 1 and `causedByAutomationId`".

(b) The wait is narrower than the criterion that tests it. L18 §5.7.3 step 5:

> "While an integration tool call of a run of the same automation against the same source and
> account is in flight (started, result not yet committed), matching that event **for that
> automation** is deferred until the call's result is committed"

AC 68, same scenario (echo before the result commits):

> "A still runs once: its match of the echo waits for the call's result and then finds the
> `vendor_writes` row; **the second automation's run has depth + 1**."

A second automation B has no call in flight, so its match is not deferred; its lookup "again at
match time" finds no row and B's run starts at the event's stored depth (0), not A's depth + 1. The
depth-3 stop of §5.12 ("a chain through vendors stops at depth 3") therefore does not count this
hop, and AC 68's last clause cannot pass as written.

Smallest change: in step 5 replace "of a run of the same automation … matching that event for that
automation is deferred" with "of any automation's run against the same source and account is in
flight (started, result not yet committed), matching a creation or message event of that source
and account is deferred for every automation".

(c) The no-id fallback's window can start after the echo it must catch. L18 §5.12 "No id
reported":

> "whose `occurredAt` is at or after the row's `at`"

and "Through the vendor" writes the row "in the transaction that records the tool result"; §2.3
lists `at` INTEGER with no definition. §5.7.4 makes `occurredAt` "the vendor's time of the change"
— the moment the vendor created the comment, which is before the tool result comes back and is
recorded. With `at` = the time the row is written, the run's own echo has `occurredAt` < `at` and is
not matched, so the loop the fallback exists for remains; AC 68 ("the echo … within the run … is
skipped `loop` for A") fails on the fake unless the fake's clock is later than the commit.

Smallest change: in §2.3 and "No id reported" define `at` for a no-id row as "the time the tool
call started (not when its result was recorded), minus 60 s for clock difference with the vendor";
a later no-id call of the same run keeps the first row (`INSERT OR IGNORE`).

### settings-tests-renderer #11 [MINOR] — partly

L30 and L28 now agree (one dev server and one Core per worker, `KODA_ATTACH_PORT`). One restatement
outside them was not updated. L03 §5.8:

> "the Vite dev server adds `ws://127.0.0.1:7317` to `connect-src` only while the dev-attach plugin
> is registered (L30 §5.1)"

L30 §5.1 rule 4:

> "the Vite dev server adds that address (`ws://127.0.0.1:<port>` of rule 2) only when
> `?core=attach` support is…"

A worker whose Core listens on another port is blocked by the CSP L03 states.

Smallest change: L03 §5.8 → "the Vite dev server adds the attach address of L30 §5.1 rule 2
(`ws://127.0.0.1:<port>`, default port 7317) to `connect-src` only while…".

## Notes on closed items (no status change)

1. hosts-b #1. The trigger is now defined (`dataDirId` = the host database's `instance.id`) and the
   roll-back clause (`hello.changeSeqHead` below `host_sync.remote_change_seq`) makes AC 101's
   restore case testable; the verifier's two sentences are in. One path is still invisible to it:
   an autonomous host restored from an older copy that keeps working offline until its change feed
   passes the desktop's `remote_change_seq` before the next link answers `hello` with the same id
   and a higher head, so no reset happens. It needs a restore plus a long offline stretch; if it
   should be covered, the host Core has to report something that changes on restore (for example
   L02's `data.epoch`, which a Koda restore renews, in `hello` next to `dataDirId`). A file-level
   copy made outside Koda changes neither value and cannot be detected by any field.
2. storage-secrets #1. L01 §5.4, §5.10, L02 §2.2, L02 AC 10 and L30 AC 10 now say the same thing:
   an earlier boot's row is matched on `(key, principal, procedure)` without its `input_hash`,
   returns the stored result, and goes only by the 24 h TTL. "A repeat with a different … input
   hash fails `idempotency.conflict`" (L01 §5.10, AC 13) holds within one boot only; the text says
   so ("a different procedure still fails").
3. code-remote-release #1 / core-runtimes-tools #1. L08 §5.12, AC 23, AC 42, L20 §4.1 and AC 3 agree:
   the merge-driver no-marker case is the untrusted repository; in a trusted one the driver runs
   only in the sandbox. `core.gitProxy` is tested as a transport key in its own case.
4. hosts-a #8. Rule 2 needs `host_key_confirmed_at`; rule 3 covers "set but not confirmed"; item 7,
   AC 96 and L02 AC 31 state that no authentication is sent before `hosts.trustKey`. A user
   `known_hosts` match still continues without the dialog, which item 7 says explicitly.
5. guardrails #13. The `allow` branch reads the same in L09 §3.2, §4, §5.8.2 item 6, AC 78 and L06
   row 13: no new approval, `{ ok: true }`, run `queued` (head), call runs once on dispatch.
6. agents-data #4. L25 §5.2's `inbox.defaults_changed { role, from, to }` now receives a null `to`
   for a cleared `fast`/`title`; L04 says the inbox item names "the old and new model". The message
   wording for "no model" is not stated; a renderer string detail, not a rule conflict.

## Coordinator closure (after this recheck)

The two `partly` items above were closed with the smallest changes this file names:

- automations #6: L18 §5.7.3 step 5 now defers matching of creation and message events of the
  source and account for every automation while any automation run's integration call there is in
  flight; L18 §5.12 "No id reported" defines `at` of a no-id row as the start of the run's first
  such call minus 60 s, kept by later calls of the same run.
- settings-tests-renderer #11: L03 §5.8 cites the attach address of L30 §5.1 rule 2.

Result for review 06: 232 findings, none open and none partly.
