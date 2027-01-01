# Verification of review 06 — storage-secrets

Summary: 24 findings — 21 closed, 3 partly, 0 open (blockers/majors not closed: #1 BLOCKER, #6
MAJOR, #11 MAJOR)

Checked against the current text of L00, L01, L02, L03 and the owning sections the fixes moved to
(L05 §2.1/§5.3, L14 §5.9, L15 §5.8/§5.13, L18, L20, L24 §4.3/§5.13, L26 §4.1, L30 §4/§5.4).

| #   | Severity | Title (short)                                                  | Status | Where fixed (doc §)                                                                                                                           | What remains (if not closed)                                                                                                                                            |
| --- | -------- | -------------------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | BLOCKER  | Idempotency store persists secrets and a passphrase hash       | partly | L01 §3.2, §5.10, §10 #32; L02 §2.2, §7, §10 #10; L03 §3, T11, T16, §10 #46; L30 §4.2, §5.4 rule 1                                             | The leak is closed. The per-boot HMAC key contradicts L01 §5.4 / L30 §10 #10: a non-sensitive command resent after a Core restart can no longer get "the stored result" |
| 2   | MAJOR    | Never-initialised vault blocks every grant                     | closed | L03 §3 (`folders.trust` errors), §4.1 (boot row, setup rows, closing paragraph), §5.14 item 1, §6, §10 #47; L26 §4.1; L20 `code.trustProject` | —                                                                                                                                                                       |
| 3   | MAJOR    | macOS write protocol needs an await inside a sync transaction  | closed | L03 §3.1 (`vault.prepareCovered`, `vault.rowMac(…, tx, ticket)`), §5.14 write protocol; L02 §5.3; owners L05, L08, L09, L10, L16, L26         | —                                                                                                                                                                       |
| 4   | MAJOR    | Restore while vault not unlocked / database unreadable         | closed | L03 §5.14 lifecycle (foreign and same-machine rows), §10 #48; L02 §4.4 step 6, §5.8, §6, §10 #34                                              | —                                                                                                                                                                       |
| 5   | MAJOR    | `vault.rekey {}` in passphrase mode; recovery wrap lost        | closed | L03 §3 (`vault.rekey` input, `vault.setup` from `unlocked`), §4.1, §5.2, §10 #5, #52                                                          | —                                                                                                                                                                       |
| 6   | MAJOR    | `import.sanitize` leaves a runnable path and owner pairings    | partly | L02 §5.10 (export list, "nothing runs from the archive", mode bits), §7, §10 #11, #22; L05 §2.1, §5.3, §10 #43; L18 §5.14; L03 T12            | Import path closed. L05 §2.1 says a foreign restore also deletes `runtime_installs`; L02 §5.8 / §4.4 (the owner of that step) do not                                    |
| 7   | MAJOR    | HTML artifacts reach the network (WebRTC, DNS hints)           | closed | L03 §5.8 (renderer proxy, WebRTC rows), §5.10 (`FRAME_BOOTSTRAP`), T4, §10 #15; L14 §5.9; L15 §5.13                                           | —                                                                                                                                                                       |
| 8   | MAJOR    | Image proxy follows a redirect to any host                     | closed | L03 §2 (`path_prefix`, query dropped), §5.9, §5.10, §5.11 Redirects row, §10 #14                                                              | —                                                                                                                                                                       |
| 9   | MAJOR    | Post-swap import steps not durable                             | closed | L02 §4.4 (`preparing`, `sanitizing`), §5.6, §5.10, §6, §10 #21                                                                                | —                                                                                                                                                                       |
| 10  | MAJOR    | Restore revives revoked devices                                | closed | L02 §4.4 step 7, §5.8, §7, §10 #38; L24 §4.3, §5.13                                                                                           | — (L02 §11 still lists the L24 §4.3 sentence as "still open"; L24 §4.3 now carries it, so that note is stale only)                                                      |
| 11  | MAJOR    | `mcp-oauth` guard has no opt-in for private / non-443 AS (R58) | partly | L03 §5.11 (consumer row, "Confirmed authorization-server origins"), §10 #45; L15 §2.1, §3, §4.4, §5.8                                         | An authorization server that is on a private address **and** not on port 443 is "never offered" (L15 §5.8), so that case still has no opt-in                            |
| 12  | MINOR    | Anchor residual off macOS; four undefined anchor outcomes      | closed | L03 §5.14 intro, anchor bullet, sealing step, lifecycle "Re-key" and "Anchor unreadable", §5.2, §6, §10 #5, #50                               | —                                                                                                                                                                       |
| 13  | MINOR    | Revocation / covered delete while locked                       | closed | L03 §2 (`guardrail_narrowings` `col = '*'`), §3 (`folders.untrust`), §4.3, §5.14 item 1, lifecycle, §10 #49; L08, L09, L10, L16               | —                                                                                                                                                                       |
| 14  | MINOR    | `instance.id` and machine-local keys travel with an import     | closed | L02 §2.2, §4.4 step 8, §5.10 export list, §10 #39; L03 §5.14 sealing; L30 §4.1                                                                | —                                                                                                                                                                       |
| 15  | MINOR    | Renderer rules contradict frame rules                          | closed | L03 §5.8 Navigation and Egress rows, T4, §10 #55                                                                                              | —                                                                                                                                                                       |
| 16  | MINOR    | SSRF: proxy voids pinning, address gaps, L14 consumer          | closed | L03 §5.11 Address check and Proxy rows; §3.1 (`net.guardedFetch` users no longer name L14)                                                    | —                                                                                                                                                                       |
| 17  | MINOR    | `critical` disk: stop commands not exempt from `db.readonly`   | closed | L02 §5.12, §10 #15                                                                                                                            | —                                                                                                                                                                       |
| 18  | MINOR    | L03 §5.5 not the only environment list                         | closed | L03 §5.5 consumer rows and static test, §10 #53                                                                                               | —                                                                                                                                                                       |
| 19  | MINOR    | Vault contract: codes, rows, `unreadable` status               | closed | L03 §3, §3.3, §4.1, §5.1, §5.2, §6, §10 #52; L02 §2.2 (`vault.unlockAttempts`)                                                                | —                                                                                                                                                                       |
| 20  | MINOR    | Backups: no delete, reconcile, path grants                     | closed | L02 §3 (`storage.deleteBackup`, `PathGrant`, `archiveId`), §5.6, §5.7, §9, §10 #40, #42; L03 §5.8, T21; L26 §3, §5.6                          | —                                                                                                                                                                       |
| 21  | MINOR    | Wipe leaves the Keychain anchor; vendor hooks not named        | closed | L02 §5.11 steps 2 and 7, §10 #32; L01 §3.6 (`vault.anchorDelete`); L18 §5.16                                                                  | —                                                                                                                                                                       |
| 22  | MINOR    | Redactor priming of `login`; size of `row_mac.invalid`         | closed | L03 §5.6, §3.2, §10 #54                                                                                                                       | —                                                                                                                                                                       |
| 23  | MINOR    | L00 accuracy (six items)                                       | closed | L00 intro, §2, §3, §4.1 (`hin_`), §4.6 (`vault` topic), §7 ("row MAC M3"); L03 §3 Topics, §11; L01 §11                                        | —                                                                                                                                                                       |
| 24  | MINOR    | Archive rows that route a re-entered credential                | closed | L02 §5.10 ("hosts carry no trust", `endpoints`), §3 (`storage.lastImportReport`), §7, §10 #31, #41                                            | —                                                                                                                                                                       |

## Not closed

### 1. [BLOCKER] Idempotency store — partly (the fix contradicts the retry rule after a Core restart)

The defect itself can no longer occur: `sensitive` procedures write no `idempotency_keys` row and
ignore a key (L01 §3.2, §5.10; L02 §2.2; L03 §3), the eight vault and secret procedures are marked
`sensitive` with a retry-safety table, the renderer sends no key and never resends them (L30 §5.4
rule 1, §4.2), and the scans cover every table, the WAL and a backup (L03 §10 #46, L01 §10 #32).

What remains is a contradiction the fix's item 4 (per-boot HMAC `input_hash`) introduced for every
other command:

- L01 §5.4 ("Core restart and resubscription"): "Commands that carried an `idempotencyKey` are
  retried once automatically after hello (step 4 only); the Core returns the stored result if the
  first attempt had committed (§5.10)." L30 §10 #10 tests it: "is resent once with the same
  `idempotencyKey` after hello and ends `confirmed` with the Core having applied it once".
- L01 §5.10: "`input_hash` is an HMAC-SHA-256 under a per-boot random key held only in memory (rows
  of an earlier boot never match and are pruned; L02 §2.2)". L02 §2.2 says the same, and L02 §10 #10
  tests it: "after a restart a repeat of the same key and input is not matched by the old row."

A resend after a Core restart is by definition a repeat in a later boot, so a command that
committed just before the crash either runs a second time or fails; it cannot "return the stored
result". The text does not say which.

Smallest change: in L01 §5.10 and L02 §2.2 replace "rows of an earlier boot never match and are
pruned" with "a row of an earlier boot is matched on `(key, principal, procedure)` alone and returns
its stored result; its `input_hash` is not compared" (the key is a ULID minted per user action, and
no `sensitive` input ever has a row, so no oracle returns), and reword L02 §10 #10 to "after a
restart a repeat of the same key and procedure returns the stored result; the old row's
`input_hash` is never compared".

### 6. [MAJOR] `import.sanitize` — partly (foreign restore restated differently in L05 and L02)

Closed for an import: L02 §5.10 deletes every `runtime_installs`, `bridge_pairings` and
`bridge_codes` row ("nothing runs from the archive"), the export empties both bridge tables, copied
workspace files get mode `0644`, L05 §5.3 never runs a candidate inside the workspace folder, and
L02 §10 #22 / L05 §10 #43 / L18 §10 #79 test it.

The finding's Problem also said "A foreign restore has the same path." L05 §2.1 now states: "The
table is a projection: `import.sanitize` and a foreign restore delete every row (L02 §5.10;
storage6#6)". L02, which owns the step, does not: the foreign branch of §5.8 runs "the registry
reset actions of `import.sanitize` (§5.10) and L03's sealing step", `runtime_installs` is not in
`COVERED_ROWS`, and neither §4.4 sealing nor §5.8 names the table. So after a foreign restore a
`path_source = 'user'` row of the backup is still there and detection runs its version command
(only the workspace-folder and data-dir tests of L05 §5.3 apply).

Smallest change: add to L02 §4.4 sealing (restore, foreign branch) or to the foreign-branch
sentence of §5.8: "and deletes every `runtime_installs` row (L05 §2.1; detection rebuilds it)".
Bridge pairings need no change for a restore (a same-machine boot-failure restore takes the foreign
branch and must keep them).

### 11. [MAJOR] `mcp-oauth` opt-in — partly (private address and non-443 port together)

The single cases are closed: discovery stops in `confirming-issuer` with `reason =
'private_origin'` before anything is sent, `mcp.confirmAuthIssuer` stores the origin in
`mcp_servers.oauth_allowed_origins_json` for that server only, and L03 §10 #45 tests an AS on port
8443 and one on a private address.

The combination is still withheld with no opt-in. L15 §5.8: "When a discovery or endpoint URL of a
user-added server fails only the guard's address rule (a private or loopback address) or only its
port rule (not 443) … A URL failing both rules, or any other rule, is refused `net.ssrf_blocked`
and never offered." L03 §5.11 uses the same "fails only the address rule … or only the port rule"
wording. An identity provider on the same private network at `https://10.0.0.5:8443` — the
finding's own example put together, and the usual self-hosted layout — fails both rules, so R58 is
still not met for it. The consumer row of L03 §5.11 already says a confirmed origin "is exempt from
the address and port rules only", so only the offer condition is narrow.

Smallest change: in L15 §5.8 and L03 §5.11 replace "fails only the address rule … or only the port
rule" with "fails the address rule, the port rule or both, and no other rule", delete "A URL failing
both rules, or" from L15 §5.8, and add a private-address-on-8443 fixture to L03 §10 #45.
