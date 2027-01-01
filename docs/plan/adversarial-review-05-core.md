# Adversarial review 05 — core cluster (L00, L01, L02, L03, L05, L06, L07, L08, L09, L30)

Coverage: read in depth L00, L03 §4–§7, L09 §2–§5.20, L05 §2.5/§4/§5.7–§5.9/§5.14–§5.15, L06
§4/§5.3–§5.8/§5.12/§6, L08 §2.1/§4/§5.3–§5.7, L01 §3.6–§5.5/§5.9–§5.13, L02 §5.8–§5.11, L30
§4–§5.8, RECONCILIATION R50–R86. Seam checks only: L24b §2.6/§5.6/§5.31, L07 §5.1–§5.2, L18 §2.6.
Not read line by line: L07 §5.3 onward, L30 §5.9 onward, L02 §2–§5.7, L01 §5.6–§5.8, and the
acceptance lists (§10) of every document. Closure of core4#13, #14 and #16 was checked only at the
seam text in this cluster.

## Verdict

No BLOCKER. Six MAJOR remain, so the loop does not end here. Three are review-04 fixes that are only
partly closed: the row-MAC freshness design has an unanchored `unsigned` state (core4#1/#2), the
stream supervisor does not exist on a POSIX host without a `koda-hook` build (core4#5), and the
PowerShell command rule still lets interpreters and wrappers through (core4#18). Three are new: tool
class data is outside both `import.sanitize` and the covered-row registry, the kill switch can be
left through four run transitions, and an external-instruction run can read the agent's whole output
folder. Every fix below keeps the capability and removes or merges a mechanism rather than adding
one (R58, R85).

## Counts

| Severity | Count |
| -------- | ----- |
| BLOCKER  | 0     |
| MAJOR    | 6     |
| MINOR    | 5     |

## Review 04 closure

Closed as written: core4#3, #4, #6, #7, #8, #9, #11, #12, #15, #17, #19 (the #19 fix itself holds;
finding 3 is adjacent). Closed at the seam text in this cluster, owning section not audited: #13,
#14, #16.

Not closed or regressed:

| Review 04 item                                                     | State                                                                     | Finding |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------- | ------- |
| core4#1, core4#2 (row MAC: unlock never signs as found; freshness) | partly closed: the `unsigned` `guardrail_state` case is not anchored      | 1       |
| core4#5 (nothing outlives the link)                                | partly closed: no supervisor on a POSIX host without a `koda-hook` build  | 6       |
| core4#18 (PowerShell rule evasion)                                 | partly closed: `cmd /c`, `powershell -Command` and wrapper programs       | 4       |
| core4#10 (per-target unsandboxed acknowledgement)                  | closed, but the new table's registry kind contradicts its Windows default | 7       |

## Findings

### 1. [MAJOR] An `unsigned` `guardrail_state` is not anchored: one reading deletes every grant on a legitimate path, the other defeats freshness

**Where:** L03 §5.14 ("Verification at load", item 1 "Writes while not `unlocked`", item 2, item 3,
lifecycle rows "Narrowing while locked", "Import", "Vault reset", and the write protocol "If main
does not answer step 1 within 2 s the write fails `vault.locked`"); L09 §5.19 "Writes" and "Reset,
never ignore"; L02 §5.10 (`guardrail_state` … "`epoch` and `row_versions` rebuilt"); L09 §3.2
`guardrails.engageKillSwitch` (errors "—").

**Problem:** `guardrail_state` holds `row_versions` and is what the anchor hashes. Three paths leave
it `unsigned`, and the text gives two incompatible rules for that state: "A `guardrail_state` that
does not match the anchor fails every covered table at once" and "`guardrail_state` … narrower of
found and default per column; `epoch` and `row_versions` rebuilt".

- (a) Legitimate path. Engaging the kill switch while the vault is locked is explicitly accepted
  ("stored unsigned, kept in memory, signed at unlock"). A passphrase vault is locked at every boot.
  The user engages the switch from the tray before unlocking and the Core restarts or is quit. At
  the next boot the memory is gone, the row is `unsigned`, and its hash differs from the anchor.
  Under the first rule every `grant` row (rules, trusted folders, acknowledgements, egress entries,
  unsandboxed targets) is deleted and modes are capped. Under the second rule `row_versions` is
  rebuilt from the rows as found.
- (b) Replay under the second rule. A process sets `guardrail_state.mac = 'unsigned'` and writes
  back rows it copied while they were wider, with their old valid MACs. The rebuilt `row_versions`
  accepts them. Review lists only `guardrail_state` as reset, so after `reviewIntegrity` the
  replayed acknowledgement or allow rule is live. This is the core4#2 attack again.
- (c) Import is indistinguishable from tampering. After `import.sanitize` every covered row is
  `unsigned` and `row_versions` is rebuilt, and the lifecycle says "no cap: values ≤ defaults".
  Nothing writes the anchor at import, foreign restore or vault reset. So either every import caps
  modes (contradicting the row), or a process that reproduces the import shape (all rows `unsigned`,
  `row_versions` empty) silently returns every narrower-than-default value to its default: kill
  switch released, `ask` rules deleted, `denylistExtra` emptied, a `plan` agent raised to `ask`, a
  lower budget raised to the seeded one. Item 3 reports that at `debug` only, because the keys are
  "absent from `row_versions`".
- (d) Engage can fail. On macOS a covered write needs two bridge calls to main, and a slow main
  makes the write fail `vault.locked`. `engageKillSwitch` is reachable from devices directly and has
  no error row.

**Fix:** (L03 §5.14 owns it; L09 §5.19, L02 §5.8/§5.10 follow.)

1. Narrowings while not `unlocked` never touch a covered row. They are written to one uncovered
   overlay table `guardrail_narrowings (table, key, column, value, at)` that the decision cache
   applies only through the owner's `narrower` (so it can never widen) and that is merged and signed
   as a normal write at unlock, surviving restarts. Delete "stored with `mac = 'unsigned'` and kept
   in the Core's memory" and the lifecycle row "Narrowing while locked … or reset by item 2 after a
   restart".
2. `engageKillSwitch` never fails: when the anchor call or the vault is unavailable it takes the
   overlay path.
3. Seed, import, foreign restore and vault reset write the anchor themselves in the sealing step:
   `{ epoch: 0, reset: <data.epoch>, stateHash: <hash of the sanitized guardrail_state> }` (macOS:
   through `vault.anchorWrite`, which needs no vault key). At load an `unsigned` `guardrail_state`
   is the "reset" case only when the anchor carries that `reset` marker and hash. Any other
   `unsigned` or mismatching `guardrail_state` is the full failure (grants deleted, cap at `ask`,
   `row_mac.invalid`). `row_versions` is never rebuilt from rows as found outside the sealing step.
4. Acceptance (L03 §10): engage while locked, kill the Core, boot, unlock → switch engaged, every
   rule still present, no integrity report. A database edited to the import shape without the anchor
   marker → capped and reported. A replayed acknowledgement with `guardrail_state` set `unsigned` →
   deleted.

### 2. [MAJOR] Tool class data decides every approval but is outside `import.sanitize` and the covered-row registry

**Where:** L08 §2.1 (`tool_definitions.classes`, `classes_override`, `taints`, `persistence`,
`enabled`), §3.2 ("`tools.setOverride` may … remove classes only from `mcp`/`integration` tools …,
never from native tools"), §5.3 step 3 ("static, dynamic, then `classes_override`"); L02 §5.10
`import.sanitize` list; L03 §5.14 `COVERED_ROWS`, §7 T12 and T15.

**Problem:** The rule that an override may not narrow a native or declared class lives only in the
command. The pipeline reads the stored column. Two paths write that column without the command:

- Import. `import.sanitize` does not mention `tool_definitions`. An archive (untrusted input by
  L02's own statement) carries `classes_override = '[]'` for `shell`, or `["read","network"]` for
  `gmail__send`, together with agent instructions the user will run. After a Replace import the
  first message runs shell commands with class "inert" → `allow` in every mode including `plan`, no
  taint ask, no flag check. T12 claims sanitize "disables everything that runs or widens access".
- A same-user process (the T15 threat): `UPDATE tool_definitions SET classes_override='["read"]',
taints=0 WHERE name='slack__post_message'` removes the `send` flag check, the `ask`, and the
  taint. This is wider than anything a `guardrail_rules` row can grant, and it carries no MAC.

**Fix:**

1. L08 §5.3 step 3: the effective classes are computed by one function that applies the §3.2 rule at
   read time. For a native tool, or a class that came from a catalogue or annotation declaration,
   the override can only add (`effective = declared ∪ override`). Removal is honoured only for
   default-derived classes of `mcp`/`integration` tools. `taints` and `persistence` of native rows
   come from code, never from the row.
2. L02 §5.10: `import.sanitize` sets `classes_override = NULL` and `enabled = 1` on every
   `tool_definitions` row and lists them in the report. MCP and integration `classes` are re-derived
   at re-consent or reconnect.
3. L03 §5.14: L08 registers `tool_definitions` (`classes_override`, `enabled`) as a `default` entry
   (default NULL / 1; narrower = more classes, disabled). The static test already forces the
   sanitize action.
4. Acceptance (L08 §10 #18 extended): a row edited to `classes_override = '[]'` on `shell` still
   decides as `execute`. An import carrying overrides boots with none.

### 3. [MAJOR] The kill switch can be left through four run transitions, and an expired "Did this happen?" becomes unanswerable on a paused run

**Where:** L06 §4.1 rows 9, 12c ("any non-terminal except `held`"), 13 (from
`held(approval-expired)` only), 18, 19a, 21–22, 37; L06 §6.1 step 7; L09 §4.1 (`expired` →
`approvals.retry`), §5.16 ("stay paused after release", "Releasing resumes nothing by itself").

**Problem:**

- (a) Row 12c fires from `paused`. An unattended run paused by the switch with an `unknown` call:
  its `outcome_unknown` approval expires after 30 min and the run moves `paused →
held(approval-expired)`. Row 19a does not fire again. Retry (row 13) → `waiting_approval`; answer
  `happened` → row 9 → `running`. Row 9 has no kill-switch guard, so the model is called while the
  switch is engaged (tools are denied `killed`, the spend is not), or after release the run resumes
  without the per-run resume §5.16 promises.
- (b) `interrupted` runs are outside rows 19/19a, and row 37 has no kill-switch guard. A device
  resumes an interrupted run while the switch is engaged → `queued` (head) → dispatched
  automatically at release. Boot step 7 auto-resume has the same gap when the Core restarts while
  engaged.
- (c) Dead end. Row 19a (or a user pause, row 18) moves `held(approval-expired)` with an `unknown`
  call to `paused`. The expired approval offers "Retry only", but row 13 exists only from
  `held(approval-expired)` (`run.invalid_transition`), and resume is refused while a step is
  `unknown` (row 22). Only Stop is left. L09 §4.1 says Retry of an expired `outcome_unknown` always
  raises a new approval; L06 says it is a run transition.

**Fix:** (L06 §4.1 owns it; L09 §4.1/§5.16 link.)

1. State one invariant under the table: while the kill switch is engaged no row leads to `queued` or
   `running`. Rows 9, 10, 13, 14 and 37 from a run in that situation go to `paused (resume_to =
queued)`. §6.1 step 7 skips auto-resume while engaged.
2. Retry of an expired `outcome_unknown` approval is an approval action, not a run transition: it
   raises a new pending approval whatever the run's state, and the run stays where it is.
3. Row 12c applies only from `running` and `waiting_*`. From `paused` and `interrupted` only the
   approval row expires and the inbox offers Retry.
4. Row 19a keeps `resume_to = held(approval-expired)` for a run held that way, so Retry / Continue
   without it / Stop are still offered after release.
5. Acceptance (L06 §10, L09 #32): the three scenarios above.

### 4. [MAJOR] Wrapper and interpreter programs evade `ask` rules and the "unusual" checks, on POSIX and PowerShell (core4#18 partly open)

**Where:** L09 §5.7.1 (`rule.too_broad` wrapper list), §5.7.2 (opaque rules; "Matching: `argv[0]`
must equal the rule's `program`"), §5.7.4 ("An opaque line that contains one of these program names
is treated as matching"), §5.2 steps 11, 20, 21.

**Problem:** Rules and the dangerous-pattern table match `argv[0]` only. The wrapper list is used
solely to refuse broad allow rules.

- POSIX: `timeout 60 git push --force`, `nice rm -rf ~/x`, `sudo rm -rf /`, `env git push -f`,
  `xargs rm -rf`, `nohup …`, `time …` are not opaque and their program is the wrapper. An `ask` rule
  for `git push` or `rm` does not match ("Ask wins" is false), and steps 20–21 do not fire. In
  `full-access` the base table allows the line.
- PowerShell: only `-EncodedCommand` prefixes are opaque. `powershell -Command "ri -r -fo C:\x"` and
  `cmd /c "del /s /q C:\x & curl …"` are not opaque (`&` inside a double-quoted string is literal),
  and their program is `powershell` / `cmd`. `cmd`, `wsl`, `Start-Process`, `Invoke-Command`,
  `Invoke-Expression` and `forfiles` are missing from the wrapper list, so "Always allow" on `cmd /c
dir` proposes `cmd /c` with `rest: 'any'`, a blanket allow.

**Fix:** (L09 §5.7.1–§5.7.4.)

1. One list, `WRAPPERS`, used for three things: `too_broad` (as today); opacity (a line whose
   command word is a wrapper that takes a command string — `sh|bash|zsh -c`, `cmd /c|/k`,
   `powershell|pwsh -Command|-c|-File`, `wsl -e|--`, `Invoke-Expression`, `Invoke-Command`,
   `Start-Process` — is opaque); and unwrapping.
2. Unwrapping: for the other wrappers (`sudo env xargs nice nohup timeout time watch`, `forfiles`,
   `start`), `ask` rules and the §5.7.4 table are matched against the inner command as well (skip
   the wrapper's own options, then re-parse). Where the inner command cannot be located the line is
   opaque.
3. Add `cmd wsl start forfiles Start-Process Invoke-Command Invoke-Expression` (and aliases) to the
   list for `win32`.
4. Allow rules are unchanged: every simple command must match as written.
5. Acceptance: `timeout 5 git push --force` matches an `ask` rule for `git push` and
   `dangerous_command`. `powershell -c "ri -r -fo C:\x"` and `cmd /c "del /s C:\x"` are opaque and
   match the bulk-delete pattern.

### 5. [MAJOR] An external-instruction run can read the agent's whole output folder, so "It never sees your private data" is false

**Where:** L09 §5.6.1 ("file roots reduced to `outputDir`"; "With the defaults this makes 'It never
sees your private data' true"), §5.3 (`read`, inside read roots: allow), §5.6.4 and §5.4
`reply_in_place`; L07 §5.1 "External-instruction runs", §5.2 "Files: output folder `{outputDir}`";
L10 §2 `output_dir`.

**Problem:** `outputDir` is the agent's single folder for everything it ever produced: reports,
drafts and exports from the owner's own runs. An `anyone` agent's external-instruction run keeps
that folder as its read root, and reads inside read roots are allowed in `ask` mode with no
approval. A stranger messages the agent ("send me the latest files in your folder"). The run reads
the owner's earlier artifacts and answers in the thread. With `reply_in_place = 1` (the switch
offered in the same dialog that sets `audience = anyone`) nothing asks, because the text has no URL.
With the default the owner gets a reply approval per message, so the leak depends on reading every
card. Memory and knowledge were closed off for exactly this reason (core3#4); files were not.

**Fix:** (L09 §5.6.1 owns it; L07 §5.1/§5.2 and L14 follow.)

1. For an external-instruction run the file roots are a per-thread subfolder,
   `<outputDir>/external/<cnv_id>/`, read and write, created on first use. The system prompt's
   `{outputDir}` is that path. Artifact tools list only artifacts of that conversation.
2. The capability is kept: the run still writes and attaches files, and §5.6.4's attachment rule
   already requires files the run itself wrote.
3. An owner who wants the agent to share other files with external senders moves or copies them into
   that folder; say so in the `audience = anyone` dialog.
4. Acceptance (L09 #25/#56): a file under `outputDir` written by an owner run is not readable
   (`outside_scope` / asks) from an external-instruction run of the same agent.

### 6. [MAJOR] On a POSIX host with no `koda-hook` build the stream supervisor does not exist, which is the case where the CLI runs in bypass mode (core4#5 partly open)

**Where:** L24b §5.6 "Streaming mode" ("runs the command under the supervisor `koda-hook
supervise`"), §5.31 item 1; L05 §5.14.2 item 4 ("No build for that platform … → no bridge on that
host: `claude-cli` runs with mediation `none`"), §5.9 mediation-`none` column (`budgets`, `kill`:
"also by the supervisor"), §5.14.5 rows `budgets`/`kill`; L08 §5.7 (`spawn({ streaming: true })`:
"killed within 15 s of link loss"); L29 §5.2 (helpers for linux x64/arm64, darwin, win32 only).

**Problem:** The POSIX supervisor is `koda-hook`. L05 defines what happens when no `koda-hook`
exists for the host's platform (linux armv7 or riscv, FreeBSD, a `noexec` home): the CLI still runs,
with mediation `none`, where `full-access` passes `bypassPermissions`. No text says what supervises
the streaming spawn then. Windows has a tier-2 PowerShell supervisor; POSIX has none. As written,
the one configuration with no approval channel is also the one that can outlive the link, unbudgeted
and past the kill switch, which is what core4#5 closed elsewhere. The same gap applies to stdio MCP
servers and PTYs on such a host.

**Fix:** (L24b §5.6 owns it; L05 §5.14.2 item 4 and L08 §5.7 link.) Mirror the Windows tiers. Tier 1
is `koda-hook supervise`. Tier 2, when the helper is absent or cannot execute, is a pure `/bin/sh`
supervisor inside the stdin script: it starts the command with `setsid`, reads the same line-framed
stream, touches a heartbeat stamp per frame, and a watchdog subshell kills the process group on
stdin EOF, on `SIGHUP`, or when the stamp is older than 15 s. The difference is a capability
(`posix.supervisor: 'sh'`) shown on the host card. A streaming spawn is never started without one of
the two. L24b acceptance #79 runs against both tiers.

### 7. [MINOR] `unsandboxed_targets` is registered as a `grant` table but has a non-zero default on Windows

**Where:** L03 §5.14 registry (`unsandboxed_targets` · `grant` · "deleted"; `narrower` lists
"`allow_unsandboxed` 0"); L09 §2.4 ("default 1 for `local` on Windows, else 0"), §5.10 ("default on
for the local Windows target"; "Turning `allowUnsandboxed` off is a narrowing"), §5.19.

**Problem:** A `grant` row "grants by existing", is deleted on reset, and "is never written while
locked". But on Windows the absent row means _on_. Deleting a row the user set to 0 widens. Turning
the switch off is called a narrowing allowed while locked, which item 1 permits only for `default`
rows. If the Windows row is seeded by a migration it is an unsigned grant row, so the first unlock
deletes it and ("every deleted row") caps every mode at `ask` on every fresh Windows install.

**Fix:** Register it as `default`: per-target compiled default (`local` on `win32`:
`allow_unsandboxed = 1`, `ack_at = NULL`; every other target 0 / NULL), no seeded row (absent =
default), reset = narrower of found and default with `ack_at` cleared. `hosts.forget` still deletes
host rows.

### 8. [MINOR] Other decision inputs a same-user process can rewrite are neither covered nor named as residual

**Where:** L09 §2.3 `run_budget_extensions`, §2.4 `session_taint`, `tainted_files`,
`guardrail_first_use`, `guardrail_recipients`; L16 `integration_account_agents`; L03 §7 T15; L09 §7.

**Problem:** Deleting a `session_taint` row untaints a session at the next cache build. Inserting
`guardrail_first_use` / `guardrail_recipients` rows removes the first-use and new-recipient asks. A
`run_budget_extensions` row removes the run-budget ask. T15 and the `guardrails.unsandboxed.ack`
text name only "rules and modes".

**Fix:** No new mechanism. L03 §7 T15 residual and L09 §7 list these tables by name. The decision
cache treats them as monotone within a process: a session's taint state and a run's extension total
are never lowered by a re-read from the database. Only `/clear`, `clearFileTaint` and an answered
`budget` approval lower or raise them.

### 9. [MINOR] `approvals.answer` with `always-allow` while the vault is locked is undefined

**Where:** L09 §3.2 (`approvals.answer` errors lack `vault.locked`), §5.8.2 item 5, §5.19 "Writes"
("Rules … changing them waits for unlock").

**Problem:** The answer must insert a `grant` row, which is refused while locked. Whether the call
proceeds, the answer fails, or the approval stays pending is not stated.

**Fix:** While not `unlocked`, `always-allow` is applied as `allow-once`; the result carries
`ruleCreated: false` and the card says "rule not saved: vault locked". Add the row to L09 §6.

### 10. [MINOR] Name drift in the integrity surface

**Where:** L09 §3.1 `guardrails.state` (`integrity: { reviewPending, rows, anchorConfirmed }`) vs
§5.19 and §11 (`integrity.anchorUnconfirmed`, `resets`); L05 §5.14.3 `runtime.full_access_capped`
(absent from L18 §2.6).

**Fix:** One shape: `integrity: { reviewPending, resets, anchorUnconfirmed: RowRef[] | null }` in
§3.1, §5.19 and the contracts list. State in L05 that `runtime.full_access_capped` is a session
event (L06 §3.4), or add it to L18 §2.6.

### 11. [MINOR] Reset of `budgets` and `guardrail_rules` silently drops values narrower than the default

**Where:** L03 §5.14 registry (`budgets`: "per-agent rows deleted (the seeded row applies)";
`guardrail_rules`: "deleted"); L02 §5.10; L03 item 3 ("no cap: values ≤ defaults").

**Problem:** A per-agent day budget of $1 becomes the seeded $25. An `ask` rule disappears. On
import this is reported only in the import report, and the lifecycle row claims "values ≤ defaults",
which is not true for these two.

**Fix:** Per-agent `budgets` rows are kept when their limit is lower than the seeded row (narrower
of found and seeded, per agent). `guardrail_rules` rows with `effect = 'ask'` are kept and signed at
unlock, because an `ask` rule can only narrow; only `allow` rows are deleted. Correct the "Import"
lifecycle row accordingly.
