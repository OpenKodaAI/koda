# Adversarial review 05 (edge cluster) — L15, L16, L20, L23, L24, L24b, L26, L27, L28, L29

Coverage: read in full L24b §2.3–§2.8, §3.2, §4, §5.10–§5.34, §6, §7, ACs 46–84; in part L24
§5.3–§5.9, L16 §5.11–§5.12, L23 §5.11, L15 §5.8, L29 §5.5 and `rollout.yml`, L03 §5.11, L09 §5.20,
L21 §5.12, RECONCILIATION R72–R82, L28 S17/S19. Not read: L26, L27, most of L20, L28, L29, the first
half of L24b, L23 §5.1–§5.10, the L16 catalogue. Nothing was executed.

## Verdict

The review-04 fixes hold for most items, and the L24b rewrite (desired-state installs, mutual
challenge, desktop-decided home calls, paged flush) is coherent in its main lines. Two
ordering/carrier defects in the new reconnect and run-sync design are blockers: as written they drop
the runs and spend of a removed install, and detach every mirror whose host run spawns a sub-agent
while linked. Six further defects need a design decision; all have fixes that remove a mechanism or
reuse an existing one, with no new capability. L24b is not yet consistent end to end between §3.2,
§4.6/§4.8, §5.16 and §5.28 on those points.

## Counts

| Severity | Count |
| -------- | ----- |
| BLOCKER  | 2     |
| MAJOR    | 6     |
| MINOR    | 7     |

## Review 04 closure

Closed as verified in the current text: edge4 #2, #4, #5, #7, #8, #10, #11, #12, #13, #14, #15, #16,
#17, #18, #20. Not closed or regressed:

| Review 04 item                     | Status                                                                                     | Finding |
| ---------------------------------- | ------------------------------------------------------------------------------------------ | ------- |
| #1 deferred replay order           | closed for the reconnect case; open for runs created while linked or between steps 4 and 6 | 2       |
| #3 install split brain             | closed, but the new deletion rule regressed run sync                                       | 1       |
| #6 replay dedup                    | closed, but the new prune rule contradicts "never dropped"                                 | 4       |
| #9 autonomous host across versions | closed for a major change; open for `newer_on_host` on the same major                      | 5       |
| #19 feed replay                    | closed against replay; the counter itself is in a replaceable asset                        | 12      |
| #21 L28 scenarios                  | S17a/S17b and S19a/S19b added; the S17 headline still asserts the old claim                | 15      |

## Findings

### 1. [BLOCKER] A removed install's row is deleted in step 3, so step 4 rejects every run and ledger row the host fired for it

**Where:** L24b §2.8 (deletion rule under the `host_installs` table), §4.8 rows `uninstall_owed` and
`desktop`, §4.6 rule 5, §5.28 steps 3–5, §5.33.9; L18 AC 42; L21 §5.12 rule 2.

**Problem:** §2.8 says "A row is deleted only when `desired = 'removed'`, `uninstall_owed = 0` and
its intake state has been adopted"; §4.8 `desktop` says "row deleted once L18 merged the intake".
All three conditions become true inside the step-3 reconcile. Step 4 then accepts an autonomous run
header "only for an `installId` this host's `host_installs` names", and "a header that fails these
checks is skipped … nothing else of that run is accepted later". L18 AC 42 and L21 rule 2 reject the
run rows and ledger rows too.

Scenario: the host fires an automation for two weeks while the desktop is off. The user unmarks it,
turns autonomy off, or chooses "Take over now". At reconnect step 3 removes the row; step 4 discards
two weeks of runs, their mirrors and their spend. The budget ledger under-counts real money, and the
"Also ran on <host>" duplicates of §4.8 note ³ (ACs 58 and 73, S17b) can never be recorded.

**Fix:** L24b §2.8 and §4.8: a removed row is deleted only after a full run sync, automation-run
sync and ledger pull (steps 4–5) have completed after the reconcile that reported it
`removed`/`tombstoned`. Add `removed_at` and delete once `runs_cursor`, `automation_cursor` and
`usage_cursor` were advanced by a sequence that started after it. §4.6 rule 5 reads "an `installId`
of a `host_installs` row of this host in any state, including removed rows not yet deleted". Add an
AC: uninstall while unreachable after three host-fired runs → the three runs and their ledger rows
appear once after reconnect.

### 2. [BLOCKER] Runs the host creates while linked have no carrier for their headers; their first event detaches the mirror

**Where:** L24b §3.2 `hostlink.sessions.watch` ("`{ changeSeq, sessions: { hostSessionId, lastSeq }[], usageHead, approvals }`",
and "This table is the complete list"), §5.16 "Runs" ("or, while linked, from the watch stream's run
headers"), §5.27 rule 1, §5.28 steps 4–6.

**Problem:** §5.16 says a sub-agent, autonomous or host-decided run gets its `host_runs` row "from
the watch stream's run headers" while linked, but the watch payload has no run headers and
`hostlink.runs.after` is called only in reconnect step 4. §5.27: "Every run id an event names must
be a `host_runs` row" and "a mirrored `run.created` for a run without such a row rejects the page",
which moves the mirror to `detached` (final for that session). So any host run that spawns a
sub-agent while linked detaches its mirror, as does any installed automation that fires while
linked. The same gap exists inside the reconnect sequence: a run created after step 4's last page is
unknown to the step-5 pull and its deferred call in step 6 is refused `rpc.forbidden`. AC 69 covers
only runs started offline.

**Fix:** one run-header feed, not two. Add `runsHead` (the host's run-header cursor head) to the
`hostlink.sessions.watch` payload in §3.2. On every watch item whose `runsHead` is past
`host_sync.runs_cursor`, the desktop calls `hostlink.runs.after` until exhausted before pulling any
session page or ledger page of that item and before the next flush page. Step 4 becomes "the first
execution of that rule". Delete "the watch stream's run headers" from §5.16. ACs: a linked host run
spawns a sub-agent → the mirror stays `live`; an automation fires between step 4 and step 6 and
defers a write → applied once.

### 3. [MAJOR] An in-flight `home.mcp.call` at link loss is undefined on both sides, so a `send`-class tool can run twice

**Where:** L24b §3.2 row `home.mcp.call` (link down: "`host.home_unreachable` (retryable)"; "a tool
outside `read` is never re-sent by the desktop"), §5.19, §5.20; L09 §5.20 ("the call parks up to the
approval's expiry"); L08 §4.1.

**Problem:** The call parks on a desktop approval for up to the L09 expiry, and link drops during
that time are normal. The text defines only calls made while down. For a call in flight: the host
tool gets a retryable error, and the desktop approval stays answerable. The user approves, the mail
is sent, and the result sits in `host_home_calls` under a `callId` the host will never repeat. After
reconnect the model retries with a new tool call (new `callId`), a second approval is raised, and
the mail goes out twice. The same gap exists for a live `home.*` write whose reply is lost: nothing
says the host defers it under the same `callId`.

**Fix:** L24b §5.19, one rule for every `home.*` command: a call sent before the link dropped is not
failed. The host keeps the tool call open and repeats it with the same `callId` as the first item
after the reconnect sequence, receiving the stored result or re-attaching to the parked approval.
`host.home_unreachable` applies only to calls first made while not linked. If the run's own limits
end the wait, L08 §4.1 settles it as outcome unknown for non-`read` classes (asks; never an
automatic retry under a new id). On the desktop, a parked call whose link dropped keeps its
approval, and its result is stored for the repeat. AC with a link drop during the approval → one
execution.

### 4. [MAJOR] The prune rule deletes `needs_user` rows, contradicting "a write that fails on replay is never dropped"

**Where:** L24b §5.19 ("A `stored` row is deleted once a later flush answer has listed it in
`stored` … and the desktop then prunes its `host_home_calls` row"), §2.8 `host_home_calls`
(`payload_json` "kept only while `outcome = 'needs_user'`"), R77.

**Problem:** A replayed write that fails is answered `{ status: 'failed' }`. The host stores that
result and lists the id in `stored` on the next page, and the desktop "then prunes" the row. That
row holds the payload behind the inbox item's "Apply now"/"Discard", so the item survives with
nothing to apply. The same prune hits a row whose outcome is `pending_approval` before its approval
is answered. AC 70 tests only the prune, AC 71 only the creation.

**Fix:** §5.19 and §2.8: `stored` only makes a row eligible for pruning. It is pruned when eligible
and its `outcome` is `applied`, `denied` or `discarded`. `needs_user` and `pending_approval` rows
stay until `hosts.resolveDeferred` or the approval resolves. AC 71 gains "after two further flush
pages the payload is still applicable".

Simplification: replace the `desktopHeld`/`stored` id lists (unbounded in a 4 MiB frame) with a
`seq` ack like `hostlink.sessions.ack` — the flush request carries `ackedSeq` and the host deletes
`stored` rows ≤ it.

### 5. [MAJOR] An autonomous host is not quiesced under `newer_on_host` on the same contract major

**Where:** L24b §5.22 table row "host database newer", the `quiesced` bullet (trigger: "a different
contract major in the §5.14 challenge"), §5.28 last paragraph ("or the host is `newer_on_host` … An
autonomous host in that situation is `quiesced`").

**Problem:** §5.28 asserts quiescence for both `frozen` and `newer_on_host`, but the only trigger is
a major mismatch in the challenge. A rolled-back desktop on the same major gives the host nothing to
react to. The host keeps firing installed automations while "nothing else is sent": no reconcile
(owed removals, pauses), no `autonomy.set` (policy), and the kill switch reduces to
`system.v1.stopRuns` of the current runs. This is edge4#9 for the second row of the table.

**Fix:** §5.14 and §5.22: the challenge's first message also carries the desktop's `schemaVersion`,
which `hello` already exchanges the other way. The host enters `quiesced` when the authenticated
desktop's major differs or its schema is older than the host's. Leaving `quiesced` stays "on the
next reconcile". Extend AC 76 with the rollback case.

### 6. [MAJOR] Host-side stops other than lease expiry have no transition in §4.8

**Where:** L24b §5.33.4 `InstallObservedV1.state` (`'unknown'`), §4.8 table and rules 1–2, §5.33.8
orphan timer ("stops every install").

**Problem:** (a) After the orphan timer the host "stops every install" and the desktop "re-pushes
the vault at step 3", but nothing says how installs fire again. The reconcile carries unchanged
generations ("changes nothing"). If the stop is reported as a `pausedReason`, the §4.8 column "host
reports an auto-pause" adopts it as `desired = paused`, which only a user re-enable clears; only
`lease_expired` is exempted (rule 2). (b) `state: 'unknown'` has no column in §4.8 and no definition
of when the host reports it. The `installed` cell under "removed or tombstoned" describes "the host
lost it", which is neither. An `uninstall_owed` row answered `unknown` (the install never arrived,
or the data dir was replaced) never gets intake, so it is never deleted and "Desktop fires" stays
"no" for good.

**Fix:** §4.8: add the column "host reports `unknown`" — `installing`/`installed`/`update_owed` →
the template is re-sent under the same `install_id`; `uninstall_owed` → `desktop` with empty intake,
`uninstall_owed = 0`. Rule 2 reads "`lease_expired` and `orphan_stopped` are observed states, never
adopted as a desired pause; the first reconcile after the vault puts are acknowledged clears them,
and the gap is not replayed". §5.33.4 states the host reports `unknown` exactly when it holds
neither the install nor a tombstone. Extend AC 59.

### 7. [MAJOR] Relay device-socket slots can be held by anyone who knows the room id

**Where:** L24 §5.8 "Traffic" ("`WS /r/<roomId>/rpc` is a device socket (≤ 4 per room)"), "Room"
("The room id … is not a secret"), §5.7 rows "Unauthenticated connection lifetime" and "Same, per
relay room".

**Problem:** The cap of 4 is applied by the relay before any handshake. The room id is in every
webhook URL (§5.8.1) and the PWA URL, and `Origin` is trivially set by a non-browser client. A
stranger keeps four sockets open and reopens them as the Core's 5 s deadline or the 60 s idle close
ends them. The Core's lockout "known device keys still connect" cannot help, because the paired
phone never gets a relay slot. Remote approvals are denied for as long as the stranger wants — the
availability property edge4#14 protected on the ingress side.

**Fix:** L24 §5.8: the Core sends a control frame `stream-verified { streamId }` once a stream's
Noise handshake completes with an `active` device key. The 4-per-room cap counts verified streams
only. Unverified streams have their own cap (4), a 5 s deadline enforced by the relay, and
oldest-first eviction when full. AC: four idle strangers do not stop a paired device from connecting
and answering an approval.

### 8. [MAJOR] MCP OAuth discovery and endpoint requests are not under the SSRF guard

**Where:** L15 §5.8 "OAuth discovery", "Client registration", "Token response", "Revocation"; L03
§5.11 ("used by every Core fetch of a URL that did not come from the user's own configuration";
consumer table).

**Problem:** The URLs of `resource_metadata`, the PRM `authorization_servers`, AS metadata,
`registration_endpoint`, `token_endpoint`, `revocation_endpoint` and `registration_client_uri` are
chosen by the MCP server or its AS, not by the user. L15 never mentions `net.guardedFetch`, and
L03's table has no consumer for them, so the address rules cannot be applied or tested. A user-added
or compromised server answers 401 with `resource_metadata="https://10.0.0.5/…"` or names an issuer
on a private or metadata address; the Core then sends GETs and, with DCR and the token exchange,
POSTs with JSON bodies into the user's network. The "issuer on another domain" confirmation comes
after discovery has already fetched.

**Fix:** L03 §5.11: add consumer `mcp-oauth` (https only, port 443, 0 redirects, 5 s / 15 s, 256
KiB, no cookies). L15 §5.8: "every OAuth request to a URL taken from server or AS metadata goes
through `net.guardedFetch('mcp-oauth')`; the only exemption is a URL whose origin equals the
user-configured server origin (so a loopback server with its own AS keeps working)". AC: a fixture
server whose PRM names `https://169.254.169.254/` fails with `net.ssrf_blocked` and no request
leaves.

### 9. [MINOR] Quiesce and `host.link_busy` can be triggered before the desktop proves `K`

**Where:** L24b §4.4 last paragraph, §5.14 steps 2–3, §5.22, §5.30.

**Problem:** `contractMajor` is in the first, unauthenticated challenge message, and "a second
upgrade gets `host.link_busy`" does not say the first must be authenticated. On the Windows
loopback-TCP fallback any local user can send a different major (the host stops automations and
answers webhooks 503) or hold an unfinished upgrade (the real desktop gets `link_busy`).

**Fix:** §5.14: the host acts on the major and counts a link only after `proofD` verifies; an
unfinished challenge has a 5 s deadline and never occupies the namespace's link.

### 10. [MINOR] L24b's TCP bridge fallback omits the response MAC that L05 requires, and sends the body before the bridge proves the key

**Where:** L24b §5.31 item 4, §7 row "Another host user reaches a CLI bridge forward"; L05 §5.14.2
item 2 ("every call (request and response)").

**Problem:** L24b defines only the request MAC, with a nonce fetched from whoever listens. In the 15
s before the supervisor kills the CLI, a listener on the freed port receives tool-call bodies; and
without L05's response MAC it could answer "allow".

**Fix:** L24b item 4 reuses the §5.14 mutual challenge under `bridgeKey` (one protocol for both TCP
fallbacks). `koda-hook` sends the body only after the bridge's proof and verifies a MAC on every
response, failing closed.

### 11. [MINOR] `koda-desk` socket path and launch-agent name differ between L23 and L24b §2.6

**Where:** L23 §5.11 items 2–3 (`dev.koda.desk.<namespace>`, socket "in `~/.koda/rts/`"); L24b §2.6
(`dev.koda.desk.plist`, no `~/.koda/rts/`; "single owner of host paths (R73)").

**Fix:** L24b §2.6 adds `n/<ns>/run/desk.sock` and names the agent `dev.koda.desk.<ns>.plist`; L23
links there. The removal rule becomes per namespace.

### 12. [MINOR] `feedSeq` is read from a replaceable release asset

**Where:** L29 §5.5 "Feed freshness", §5.7 `rollout.yml`.

**Problem:** The threat is someone who can replace release assets. Replacing `feed-seq-<channel>`
with an older validly signed one makes the next legitimate feed carry a lower `feedSeq`, which every
updated client refuses.

**Fix:** drop the asset. `feedSeq` is the signing time in Unix seconds, already in the trusted
comment as `signedAt`. The workflows refuse to sign if the value is not above the `feedSeq` of the
feed they are replacing.

### 13. [MINOR] Reconnect step 5 has no completion condition, and `host_runs` retention can precede the replay

**Where:** L24b §5.28 step 5, §2.4 ("Rows are kept 30 days after `ended_at`"), §5.33.8 (orphan up to
3650 days).

**Problem:** "the watch, whose pulls bring mirrors back to `live`" never completes on a busy host. A
run that ended more than 30 days before a late reconnect gets a row that retention may delete before
step 6 uses it.

**Fix:** step 5 is done when every mirror reached the `lastSeq` of the first watch item and
`usage_cursor` reached its `usageHead`. Retention counts from the later of `ended_at` and the sync
that created the row, and never while a deferred call names the run.

### 14. [MINOR] R79 says host grants are recorded "so they can be re-pushed"; L16 and L24b forbid a re-push

**Where:** RECONCILIATION R79; L16 §5.11 "Re-push"; L24b §5.33.3.

**Fix:** R79 wording: "so the first push can be owed and the grant revoked; a lost host copy needs
`authorizeHost` again".

### 15. [MINOR] L28 S17's headline still asserts "no double firing" without the fence

**Where:** L28 §5.5 S17 ("'Take over now' moves the automation to the desktop with no double
firing"), before S17a/S17b.

**Fix:** delete that clause from the headline; S17a and S17b carry the two assertions.

## L24b: what can be merged without losing a capability

- **Run headers:** `hostlink.runs.after` as the only feed, driven by `runsHead` on the watch
  (finding 2). This removes the "watch run headers" path.
- **Deferred acknowledgement:** a `seq` ack instead of the `desktopHeld`/`stored` lists (finding 4).
- **`host_installs.state`:** it is derived from `desired`, `generation_acked < generation`,
  `uninstall_owed` and `forced_at`. `installing` and `update_owed` are the same condition (desired
  not removed, not acknowledged). Store three values (`pending`, `applied`, `removing`) plus the
  terminal `desktop`, or derive it in the view; the "Desktop fires" rule needs only `desired` and
  `uninstall_owed`/`forced_at`.
- **Loopback-TCP authentication:** the §5.14 challenge for both the Core link and the CLI bridge
  fallback (finding 10).
