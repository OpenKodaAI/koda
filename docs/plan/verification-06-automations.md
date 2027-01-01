# Verification of review 06 — automations

Summary: 19 findings — 17 closed, 2 partly, 0 open (blockers/majors not closed: #2, #6)

Checked against the current text of L18 (§2.1–§2.3, §2.6, §3.2, §4.1–§4.5, §5.2, §5.5, §5.7–§5.15,
§6, §7, AC1–AC81, §11) and the restatements in L24b §4.8, §5.33.4, AC75, AC91 and §11; L16 §5.9 and
AC40; L01 AC26; L09 §5.6.1 and §5.14; L02 §2.3; L06 §2.1.

| #   | Severity | Title (short)                                                  | Status | Where fixed (doc §)                                                                                            | What remains (if not closed)                                                                                                                                              |
| --- | -------- | -------------------------------------------------------------- | ------ | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | BLOCKER  | Host keys merged into desktop `event_keys`                     | closed | L18 §2.3 (`event_keys` row and prose), §2.6 (`via` without `host`), §5.13.2, §5.13.3, AC66; L24b §5.33.4, AC75 | —                                                                                                                                                                         |
| 2   | MAJOR    | Item-timestamp keys double-fire; undefined `occurredAt`        | partly | L18 §5.7.1 (change version), §5.7.3 step 2 table and step 5, §5.7.4, §5.13.3, AC63; L24b AC91                  | §5.7.3 step 2 lead sentence still says every key is identical on every receiver; step 5 reads a "previous" `event_items.updated_at` that nothing carries to the consumer  |
| 3   | MAJOR    | Host-accepted webhook delivery ids do not come back            | closed | L18 §4.3 (paragraph after the table), §5.13.2 seed, §5.13.3 (`delivery` form), AC67; L24b §5.33.4, AC75        | —                                                                                                                                                                         |
| 4   | MAJOR    | `/events/` deliveries reserve no id; re-read rule too narrow   | closed | L18 §2.3 (`dlv:` rows), §4.3 `/events/` list, §5.5, §5.7.3 step 3.2, §7, AC57                                  | —                                                                                                                                                                         |
| 5   | MAJOR    | Test / Run now of a payload-is-request automation runs `owner` | closed | L18 §5.8, §5.9 table row and note ¹, AC18                                                                      | —                                                                                                                                                                         |
| 6   | MAJOR    | Self-trigger through the vendor                                | partly | L18 §2.3 `vendor_writes`, §2.6, §5.7.3 step 2 and 5, §5.7.4, §5.12, §7, AC68; L16 §5.9, AC40                   | §5.12 text is broken ("depth" / list item "1 and …", reads as "− 1"); nothing orders the `vendor_writes` write before the vendor's echo, and an MCP tool may report no id |
| 7   | MAJOR    | `catch-up(n)` against overlap and queue depth                  | closed | L18 §4.2 (`queued` row), §5.2, §5.10, AC4                                                                      | —                                                                                                                                                                         |
| 8   | MAJOR    | Local-only rules missing from the command table                | closed | L18 §3.2 (`create`, `update`, `setEnabled`), §4.1 (`import` row), AC69; L01 AC26                               | —                                                                                                                                                                         |
| 9   | MINOR    | Install return is not a missed-run scan trigger                | closed | L18 §5.2, §4.4, AC70                                                                                           | —                                                                                                                                                                         |
| 10  | MINOR    | Pause cause arising while paused                               | closed | L18 §4.1 "paused (any) / toggle on", §3.2 errors, AC71                                                         | —                                                                                                                                                                         |
| 11  | MINOR    | Routine provenance not monotonic                               | closed | L18 §5.15 "Provenance", AC72                                                                                   | —                                                                                                                                                                         |
| 12  | MINOR    | Handoff source includes skip, test, dup rows                   | closed | L18 §5.8, AC73                                                                                                 | —                                                                                                                                                                         |
| 13  | MINOR    | Fingerprint undefined                                          | closed | L18 §2.1 (`skip_if_unchanged`, `last_fingerprint`), §4.2, AC16                                                 | —                                                                                                                                                                         |
| 14  | MINOR    | Kill-switch step on subscription deliveries                    | closed | L18 §4.3 `/events/` list, §6, AC74                                                                             | —                                                                                                                                                                         |
| 15  | MINOR    | §2.6 catalogue disagreements                                   | closed | L18 §2.6 rows `webhook.received`, `pr.merged`, `issue.updated`, "Automation run outcomes", AC75                | —                                                                                                                                                                         |
| 16  | MINOR    | AC5 wall time does not repeat                                  | closed | L18 AC5                                                                                                        | —                                                                                                                                                                         |
| 17  | MINOR    | No drop reason for a non-owner sender                          | closed | L18 §2.3 `bridge_drops`, §2.6, §3.2 `bridge.startPairing`, §5.14 rule 2, AC76                                  | —                                                                                                                                                                         |
| 18  | MINOR    | 60/min limit on a shared subscription                          | closed | L18 §4.3 step 2 and `/events/` list, §4.5, §5.7.2, `last_throttled_at` (§2.3; L02 §2.3), AC77                  | —                                                                                                                                                                         |
| 19  | MINOR    | Port fallback with a tunnel configured                         | closed | L18 §6 "Listener port in use", §2.6 `automation.listener_failed`, AC78                                         | —                                                                                                                                                                         |

## Not closed

### 2. [MAJOR] Hand-over dedup for sources keyed by an item timestamp — partly

The fix itself is in: §5.7.1 separates the ordering-only "vendor version" from the per-field
"change version" (Linear, Jira, PagerDuty only), the §5.7.3 step 2 table gives every other source a
receiver-scoped key, §5.7.4 defines `occurredAt`, and step 5 / §5.13.3 match a `value` entry on the
previous stored observation and consume it. AC63 has the ClickUp and Sentry cases. Two things
remain.

(a) A restatement still contradicts the fix. §5.7.3 step 2 opens: "It becomes the envelope of
§5.7.4 and a **dedup key**, built only from vendor ids and vendor versions, so it is identical for
the same occurrence whether it came from a poll, a webhook or a host on its own (work5#1)". The
table directly below has the row "`<item kind>:<vendor id>:<field>:<receiver>:<change_seq>`
(receiver-scoped…)", and §2.3 says "except the receiver-scoped field-change keys … which stay on
the receiver that made them". Smallest change: end that sentence with "…or a host on its own,
except the receiver-scoped field-change keys of the fourth row" and replace "vendor versions" by
"per-change vendor records".

(b) The value-form rule cannot be evaluated where it is placed. §5.7.3 step 5 (the `triggers`
consumer) compares "the desktop's previous stored observation of the item
(`event_items.updated_at` as it was before this diff…)" with `through`. The diff of step 3 has
already overwritten `event_items.updated_at` in its own transaction, the consumer runs later from
the stored event (§5.11), and the `integration.event_received` payload of §2.6
(`{ source, accountId, name, dedupKey, resource, via, payloadBlobId, fields, causedByRunId?,
causedByAutomationId? }`) carries no such time. Smallest change: add `previousObservedAt?` (the
row's `updated_at` before the diff, null when there was no row) to that payload in §2.6 and name it
in step 5 and in the §11 contracts list.

### 6. [MAJOR] An automation retriggers itself through the vendor — partly

The mechanism is in: `vendor_writes` (§2.3), the stamp in §5.7.3 step 2 (`chain_depth` + 1,
`causedByRunId`, `causedByAutomationId`, `createdByKoda`), the `loop` skip in step 5 and §5.12,
L16 §5.9 passing `{ source, accountId, vendorItemId, runId }`, AC68 and L16 AC40. Three things
remain.

(a) The §5.12 paragraph "Through the vendor" is broken by formatting and now contradicts the rule
it states. It reads "…the event carries the run's depth" followed by a list item "- 1 and
`causedByAutomationId`, so an automation that answers in the thread it watches does not fire on its
own answer…" (a line that began with "+ 1" was turned into a bullet). §5.7.3 step 2 says "the
event's `chain_depth` = the row's `chain_depth` + 1". Smallest change: rejoin the sentence as "the
event carries the run's depth plus 1 and `causedByAutomationId`, …" in one paragraph.

(b) No ordering between the write and the vendor's echo. §5.12 writes the row "in the transaction
that records the tool result"; §5.7.3 step 2 stamps an event only if the row exists when the item
is ingested, and step 4's `INSERT OR IGNORE` means a later poll never re-stamps it. §5.7.1 gives
webhook latencies of ≤ 3–5 s and vendors send at once, so a webhook for the run's own comment can
be ingested before the tool result commits; the event is then stored at depth 0 with no
`causedByAutomationId` and the automation fires on its own answer, which is the defect of the
finding. Smallest change: in §5.7.3 step 5 the `triggers` consumer looks up `vendor_writes` again
at match time, and for a creation or message event of an account with an integration tool call in
flight it waits for that call's result before matching (state the bound, for example the tool
timeout).

(c) L16 §5.9: for MCP tools the id comes from `toolPolicy.createdIdPath`, "absent → no id is
reported". For such a tool no `vendor_writes` row exists and the loop of the finding is unchanged.
Smallest change: L16 §5.9 requires `createdIdPath` for every item-creating tool of a source that
has event triggers in L18 §5.7.1 (catalogue job check), or L18 §5.12 adds: when a run's
item-creating call reported no id, creation and message events of that source and account whose
`actor.id` is the account's own user are skipped `loop` for that run's automation for the next
poll interval.
