# Verification of review 06 — core-runtimes-tools

Summary: 18 findings — 16 closed, 2 partly, 0 open (blockers/majors not closed: #1, acceptance
criterion only; the normative fix is complete)

| #   | Severity | Title (short)                                                  | Status | Where fixed (doc §)                                                                                                                                                                                                                           | What remains (if not closed)                                                                                                                                                               |
| --- | -------- | -------------------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | BLOCKER  | Hardened git `-c` set incomplete                               | partly | L08 §5.12 (git program-key list, enumeration, environment, merge drivers), §7, criteria 23, 41, 42; L20 §4.1, §5.1, §5.6, §7, criteria 3, 25; L03 §5.5 git row                                                                                | L08 criterion 23 puts `core.gitProxy` in the same single fixture as the 401 fetch and the pull, which §5.12 refuses with `git.url_refused`, so the `core.askPass` path is tested vacuously |
| 2   | MAJOR    | External-instruction file scope on CLI runtimes with `scope` N | closed | L09 §5.6.1 "CLI runtimes" items 1–3 and closing sentence, criterion at line 1972; L05 §5.7 rule 4, §5.16, §5.9 letters table ("external"), criterion 39; L10 §2 `external_runtime_acks`, §5.5.1; L18 §4.2, §5.14; L25 §5.2 `external-runtime` | —                                                                                                                                                                                          |
| 3   | MAJOR    | Stream buffer not measurable on `MessagePort`                  | closed | L01 §3.3 `streams.ack`, §5.7 credit rule and limits table, §5.10 fallback `ack`, criterion 16; L30 §5.5 "Acknowledgement", §10 #34                                                                                                            | —                                                                                                                                                                                          |
| 4   | MAJOR    | Supervisor kills a migrating Core after 30 s                   | closed | L01 §3.6 `boot.progress`, §4.1 rows for `starting` and `safe-starting`, §5.2 step 5, §6, criterion 30, §11; L02 §5.4 item 3                                                                                                                   | — (note below, not part of the finding)                                                                                                                                                    |
| 5   | MINOR    | Matrix cell has no one-letter rule; criterion 10               | closed | L05 §5.9 letters table and "Which rows need acknowledgement", §5.7 rules 1–2 and closing paragraph, §5.15 item 1, criteria 9, 10, 21                                                                                                          | —                                                                                                                                                                                          |
| 6   | MINOR    | Stored `classes` of MCP/integration rows                       | closed | L08 §5.3 step 3, criterion 18; L03 §7 T15; L09 §5.19                                                                                                                                                                                          | —                                                                                                                                                                                          |
| 7   | MINOR    | "Always allow" forwarded as session grant                      | closed | L05 §5.6 (`codex`, `acp`), criterion 27                                                                                                                                                                                                       | —                                                                                                                                                                                          |
| 8   | MINOR    | Step ordering inversions                                       | closed | L08 §5.3 step 4 and "Ordering inside a step", criterion 20                                                                                                                                                                                    | —                                                                                                                                                                                          |
| 9   | MINOR    | Home-call rule misses `inert` calls                            | partly | L08 §4.1 (three sets, home-effect set, table row), §2.2 `unknown_class`, §5.10, criterion 38; L24b §5.19                                                                                                                                      | L09 §5.18 "Link loss during a call" still says "outcome unknown for classes outside `read`"                                                                                                |
| 10  | MINOR    | Process set keyed on class `execute`                           | closed | L08 §4.1 process set and table rows, §5.10 `ci_dispatch` (`publish`), criterion 43                                                                                                                                                            | —                                                                                                                                                                                          |
| 11  | MINOR    | Live deltas and ring file not redacted                         | closed | L08 §3.3 "Streaming redaction", §7, criterion 44; L03 §3.1 `redactor.stream`, §5.6, T16                                                                                                                                                       | —                                                                                                                                                                                          |
| 12  | MINOR    | Stale or contradictory text (six items)                        | closed | L08 §5.7 rules (no temp file; full re-verify list), criterion 13 ("fake SSH server"), §2.1 `deferred_override`; L05 criterion 29 (`cli/`), §5.13 `codex` (`untrusted`), criterion 44                                                          | —                                                                                                                                                                                          |
| 13  | MINOR    | Principal table forbids two callers                            | closed | L01 §3.2 `principals` metadata, §5.9 rows for `pairing` and the bridge-internal client, §3.6, criterion 11                                                                                                                                    | —                                                                                                                                                                                          |
| 14  | MINOR    | Supervisor and bridge gaps                                     | closed | L01 §4.1 (safe-state rows, "any other state" row, `invalid_config` / `sqlite_too_old` → `failed`), §3.6–§3.7 `core.host_timeout`, §5.7 (257th stream), §3.1 step 5 (queued `requestPort`), criterion 31                                       | —                                                                                                                                                                                          |
| 15  | MINOR    | Last window closed quits while serving                         | closed | L01 §5.5 stay-alive row, criterion 7                                                                                                                                                                                                          | —                                                                                                                                                                                          |
| 16  | MINOR    | Idempotency results of `sensitive` commands                    | closed | L01 §3.2 `sensitive`, §5.10 "Sensitive procedures are never stored" (no row at all, a different mechanism than the proposed fix), criterion 32; L02 §7                                                                                        | —                                                                                                                                                                                          |
| 17  | MINOR    | `runtimes.maxProcesses` at the cap                             | closed | L05 §5.12 limits row, criterion 40                                                                                                                                                                                                            | —                                                                                                                                                                                          |
| 18  | MINOR    | Guarantees with no acceptance criterion                        | closed | L01 criteria 13 (`idempotency.conflict`) and 34; L05 criterion 41; L08 criterion 46                                                                                                                                                           | —                                                                                                                                                                                          |

## Not closed

### 1. [BLOCKER] Hardened git `-c` set — partly (acceptance criterion only)

Every normative part of the fix is in place: L08 §5.12's git program-key list covers
`core.askPass`, `core.gitProxy`, the four `gpg.*.program` keys, `gpg.ssh.defaultKeyCommand`,
`commit.gpgSign` / `tag.gpgSign`, merge and diff drivers, `url.*.insteadOf`,
`remote.*.uploadpack|receivepack|vcs` and submodules; the environment sets `GIT_ASKPASS`,
`SSH_ASKPASS` and `GIT_PROXY_COMMAND` empty (L08 §5.12, L03 §5.5); L20 §4.1, §5.1 and §5.6 link to
the list and validate the effective URL. The scenario of the finding can no longer occur as the
rules read.

What remains is in the test that the finding said let the breach pass. L08 criterion 23 reads "a
fixture repository's `.git/config` sets every key of the list that names a program (… `core.askPass`,
`core.gitProxy`, …)" and then runs "`git_fetch` (HTTPS remote whose fake forge answers 401, no
account), `git_pull`" on that fixture. But §5.12's table says of `core.gitProxy`: "enumerated: a
repository-local value refuses fetch, pull and push with `git.url_refused`". With both keys in one
fixture the fetch and the pull are refused before git starts, the forge never answers 401, and "never
create the marker" holds without `core.askPass` (or a merge driver on `git_pull`) ever being
exercised. L20 criterion 3 names per-key cases but points at "the fixture of L08 criterion 23".

Smallest change: in L08 criterion 23, remove `core.gitProxy` from the first key list and add it to
the "Transport keys" sentence ("a repository-local `core.gitProxy`, a `url.….insteadOf` … and a
`remote.origin.uploadpack` each make `git_fetch` fail `git.url_refused` with no marker"); or state
"one case per key" instead of one fixture.

### 9. [MINOR] Home-effect set — partly

L08 §4.1, §2.2, §5.10, criterion 38 and L24b §5.19 use the home-effect set. One restatement still
carries the old rule: L09 §5.18 "Link loss during a call" (line 1478–1479): "L08 §4.1 settles the
call as outcome unknown for classes outside `read`". An `inert` `delegate` has no class outside
`read`, so this sentence contradicts L08 §4.1 ("whatever its classes — `delegate` and `channel_*`
(`inert`) included").

Smallest change: replace "for classes outside `read`" with "when it is in L08's home-effect set".

## Notes (closed items, no status change)

- #4: L01 §5.2 step 5 and L02 §5.4 require `boot.progress` "at least every 10 s" during the
  pre-migrate `VACUUM INTO`. Neither says where that statement runs (L02 names a worker only for
  the daily backup); a synchronous call on the Core thread could not send the message. The rule as
  written closes the finding; the implementer must run the backup off the Core thread.
- #1: L20 §5.1 "Base env" says `GIT_EDITOR=true` while L08 §5.12 and L03 §5.5 say `GIT_EDITOR=:`.
  Equivalent in effect and not part of the finding.
