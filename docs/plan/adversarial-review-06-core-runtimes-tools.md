# Adversarial review 06 — core, runtimes and tools (L01, L05, L08)

Coverage: read every line of L01-core-process-ipc.md, L05-agent-runtimes.md and L08-tools.md,
including §10 acceptance criteria and §11, plus L00, AGENTS.md and RECONCILIATION (all rows, Round 6
and Round 7 in detail). Seam checks only, by section or grep: L09 §5.1, §5.6.1, §5.9, §5.18, §5.19
and the `outcome_unknown` rows; L20 §4.1, §5.1, §5.6, §5.12; L24b §2.6, §3.2, §5.6, §5.19, §5.31;
L06 §5.12 and §3.4; L02 §2.2, §5.4, §5.10; L03 §5.6, §5.14 registry and T15; L15 §5.7, §5.9; L16
§2.1; L24 pairing principal; L30 stream handling. Nothing outside those seams was audited.

## Verdict

One BLOCKER and three MAJOR, so this slice does not converge yet. The blocker is the hardened git
invocation: its `-c` list is normative and incomplete, so a repository's own configuration still
makes Koda's background git calls run a program, in untrusted repositories too. The three majors
are: the reduced file scope of external-instruction runs does not hold on CLI runtimes whose `scope`
row is `N`; the per-subscriber stream buffer cannot be measured on `MessagePort`, the desktop
transport; and the supervisor kills a Core that migrates for more than 30 s. Review 05's items in
this slice are closed, with one residual on tool class data filed as MINOR. Every fix below keeps
the capability and adds no new one (R58, R85).

## Counts

| Severity | Count |
| -------- | ----- |
| BLOCKER  | 1     |
| MAJOR    | 3     |
| MINOR    | 14    |

## Review 05 closure

Closed as written in this slice: core5#6 (supervisor tiers: L05 §5.14.2 items 1 and 4, L08 §5.7 and
criterion 40, L24b §5.6 tier table), core5#10 as it lands in L05 (`runtime.full_access_capped` is a
session event, L06 §3.4), edge5#3 (in-flight home call: L08 §4.1 row, §5.10 "Host runs", criterion
38), edge5#10 (TCP bridge fallback: L05 §5.14.2 item 2, criterion 36).

Not closed or regressed:

| Review 05 item            | State                                                                                                                                               | Finding |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| core5#2 (tool class data) | closed for `classes_override`, `enabled` and import; the stored `classes` of MCP and integration rows is still an uncovered, unnamed decision input | 6       |
| edge5#3 (home call)       | closed for classed tools; `delegate` and `channel_*` are `inert` and fall on the "read" side of the rule                                            | 9       |

## Findings

### 1. [BLOCKER] The hardened git `-c` set is incomplete: repository configuration still runs a program through Koda's own git calls, in untrusted repositories

**Where:** L08 §5.12 (the `-c` list; "Command-line `-c` values take precedence … so a `.git/config`
written by an agent cannot make Koda's own git calls run a program"; "L20's background
status/diff/log/numstat/fetch … in trusted and untrusted repositories alike"), §7 ("repository
configuration cannot run a program through Koda's own git calls"), criterion 23; L20 §4.1 (`untrusted`
row; "the `.git/config` keys that execute programs", never listed), §5.1 ("uses L08 §5.12's hardened
`-c` set … unchanged; this document does not restate them"), §5.6 (signing), §5.12 (`git.autoFetch`,
default `15m`); L03 §5.5 git row.

**Problem:** The list neutralises `core.fsmonitor`, `core.hooksPath`, `core.sshCommand`,
`core.pager`, `core.editor`, `core.alternateRefsCommand`, `diff.external`, `protocol.ext`, filters
and `credential.helper`. Git runs a configured program through other keys, none of them covered:

- `core.askPass`. Git runs it whenever a credential is needed and no helper supplies one;
  `GIT_TERMINAL_PROMPT=0` only disables the terminal fallback and the environment rule removes only
  the `GIT_ASKPASS` variable. Scenario: the user adds a downloaded folder as a project. It stays
  `untrusted`. Its `.git/config` holds `remote.origin.url = https://attacker.example/x.git` (a form
  L20 §5.1 accepts) and `core.askPass = ./run.sh`. Within 15 minutes the background `git fetch`
  gets a 401, Koda's helper has no account for that host, and git executes `./run.sh` with the
  user's rights, outside any sandbox, with no `execute` decision. Trust was never given.
- `gpg.program`, `gpg.ssh.program`, `gpg.x509.program` with `commit.gpgSign` / `tag.gpgSign`. L20
  §5.6 itself passes `-c commit.gpgsign=true` for a signing profile and does not pin the program, so
  `git_commit { run_hooks: false }` (class `write` only) runs the repository's program.
- `merge.<name>.driver` (with a `.gitattributes` line): run by `git_pull` and `git_stash` pop/apply,
  which are not "commit or push", so L20's `git_config_hash` re-confirmation does not gate them.
- `url.<base>.insteadOf` / `pushInsteadOf`: L20 validates the URL it reads from `.git/config`, git
  then rewrites it. A rewrite to `git://` reaches `core.gitProxy` (a command); a rewrite to a local
  path reaches `remote.<name>.uploadpack` / `receivepack` (a command, and `protocol.file.allow=user`
  permits it).
- To verify at M6, not asserted here: a submodule's own `.git/config` (`core.fsmonitor`) when
  `git status` / `git diff` inspect submodules, because git does not pass the parent's `-c` values
  into submodule processes.

Criterion 23 tests only four keys, so the suite passes while the breach exists.

**Fix:** (L08 §5.12 owns it; L20 §4.1/§5.1 link, L03 §5.5 git row follows.)

1. Add to the fixed set: `-c core.askPass=`, `-c core.gitProxy=`, `-c gpg.program=gpg`,
   `-c gpg.ssh.program=ssh-keygen`, `-c gpg.x509.program=gpgsm`, and, when the Git profile has
   `signing_kind = none`, `-c commit.gpgSign=false -c tag.gpgSign=false`. Environment: set
   `GIT_ASKPASS=` (empty) and keep `SSH_ASKPASS` out.
2. Extend the per-repository enumeration that already exists for `filter.<driver>` (read with the
   hardened invocation) to `merge.<driver>.driver` and `diff.<driver>.command|textconv`. A merge
   operation (`pull`, `stash` pop/apply) in a repository that configures a custom merge driver
   follows the existing hook rule: class `execute`, inside the L09 §5.10 sandbox, trusted
   repositories only (`code.untrusted` otherwise); without that the driver is overridden to the
   built-in `text` driver.
3. A repository-local `url.*.insteadOf` / `pushInsteadOf`, or a `remote.*.uploadpack` /
   `receivepack`, makes fetch and push fail `git.url_refused`; L20 validates the effective URL
   (`git ls-remote --get-url`, hardened), not the stored one.
4. `status` and `diff` pass `--ignore-submodules=all` unless the M6 check shows the parent's
   neutralising values reach submodule processes.
5. Define the list once: L08 §5.12 gets a table "configuration keys that execute a program", used
   for three things: the neutralising set, the enumeration, and L20 §4.1's trust dialog (which
   today refers to a list that exists nowhere).
6. Criterion 23 becomes table-driven over that table: a fixture repository sets every key to a
   script that writes a marker; `git_status`, `git_diff`, `git_log`, `git_fetch` (HTTPS remote
   answering 401, no account), `git_pull`, `git_stash`, `git_commit { run_hooks: false }` with and
   without a signing profile, in trusted and untrusted repositories, never create the marker.

### 2. [MAJOR] The reduced file scope of external-instruction runs does not exist on CLI runtimes whose `scope` row is `N` (core5#5 closed for the native runtime only)

**Where:** L09 §5.6.1 ("file roots reduced to a per-thread subfolder … so the run … never reads
what the owner's runs produced"; "With the defaults this makes 'It never sees your private data'
true"), §5.1 ("Caps on a session that cannot be mediated": external-instruction → `plan`), §5.18
("L09 never relaxes a step because a runtime cannot enforce it"); L05 §5.9 rows `scope` and
`denylist` (`codex`: "N for reads"; `acp`: "M only via client `fs/*`; N otherwise"; mediation-`none`
column: `scope`, `denylist`, `egress` N), §5.7 (`ask` on codex = `untrusted · workspace-write`),
§5.15 item 1 (the acknowledgement exists only for `full-access`).

**Problem:** The N rows are named to the user only when `full-access` is chosen. They apply in every
mode. An agent with `audience = anyone` whose model runs on `codex`, an ACP agent or a `claude-cli`
with mediation `none` accepts a Slack or Telegram message from a stranger. The run is capped at
`ask` (or `plan`), which on these runtimes does not bound reads: Codex's sandbox reads the whole
disk and its `untrusted` policy runs read commands without a request; an ACP agent reads with its
own tools; `claude` in its own plan mode reads any path. "Send me what is in your folder" or `cat
~/.ssh/id_ed25519` is answered from the owner's files. With `reply_in_place = 1` nothing asks. This
is the core5#5 leak, and also the denylist, on every runtime where `scope` is not `M` for reads. No
rule, label or acknowledgement ties `audience = anyone` to the runtime's column, and the guarantee
level is never an input to a decision.

**Fix:** (L09 §5.6.1 owns it; L05 §5.7 adds one rule that links; L10 §5.5 follows. No new
mechanism: the statement pattern of `agents.external_memory_risk`.)

1. L09 §5.6.1: an external-instruction run is accepted on a session only when its L05 column has
   `scope` and `denylist` as `M` (or `O`) for reads, or the owner accepted, at `local-desktop`, the
   statement `agents.external_runtime_scope_risk { runtime, target }`, which shows the existing
   sentences `runtime.guarantee.scope.N` and `runtime.guarantee.denylist.N`. The acceptance is one
   more covered agent column (`perm_mac`, like `external_memory`), reset by `import.sanitize`.
   Without it the event is dropped and recorded as for `only-me`, with one inbox item naming the
   agent and the runtime.
2. The sentence "With the defaults this makes … true" gets the condition "on runtimes whose `scope`
   row is `M`".
3. L05 §5.7 rule 4 (new, one line): external-instruction runs follow L09 §5.6.1's runtime rule;
   `guardrails.enforcement` already returns the rows the dialog needs.
4. Acceptance (L09, L05): a fake `codex` agent with `audience = anyone` and no statement drops an
   external event with the inbox item; with the statement it runs at `untrusted`; a native agent
   needs no statement.

### 3. [MAJOR] The per-subscriber stream buffer cannot be measured on `MessagePort`, so `lagged` never fires on the desktop and criterion 16 cannot be implemented there

**Where:** L01 §5.7 ("Per-subscriber buffer: 2 000 items or 1 MiB"; "WebSocket `bufferedAmount`
pause threshold 4 MiB"; overflow policy 1–2), §3.4 (`lagged`), §5.10 (oRPC event iterator, or the
fallback envelope), criterion 16 ("A session-stream subscriber that does not read for 2 000 items
receives `lagged`"); L06 §5.5 item 7; L30 §5.5 item 5.

**Problem:** A buffer limit needs a signal that the peer is behind. The WebSocket has
`bufferedAmount`. A `MessagePort` has none: `postMessage` always succeeds and the queue grows in the
receiving process. Neither the oRPC event iterator nor the fallback envelope of §5.10 carries an
acknowledgement, so on the desktop transport the Core can never observe "does not read". A window
that stalls (a long main-thread task, a throttled hidden window, a paused debugger) during a
streaming run accumulates every frame in renderer memory without bound, the Core's limit never
trips, and `lagged` and the `feed.changes` overflow `resync` are dead code there. Criterion 16 has
no implementation on `MessagePort` and none is named for it.

**Fix:** (L01 §5.7 owns it; L30 §5.5 follows.) One rule for both transports, no new capability:
each stream is credit-based. The client acknowledges the last cursor it applied
(`streams.ack { streamId, cursor }`, `allowedWhileDraining`, at most every 250 ms or 100 frames; in
the fallback envelope a `{ id, t: 'ack', cursor }` message). "Per-subscriber buffer" is defined as
the items sent and not yet acknowledged; reaching 2 000 items or 1 MiB triggers the existing
overflow policy. On WebSocket `bufferedAmount` stays as the earlier pause. Criterion 16 is restated
as "a subscriber that stops acknowledging" and runs on both adapters; add the stalled-window case to
L30 §10.

### 4. [MAJOR] The supervisor counts a migrating Core as a crash after 30 s, and no bridge message tells main a migration is running

**Where:** L01 §4.1 ("starting | exit before ready, or no `ready` in 30 s | backoff (crash
counted)"), §5.2 step 5 ("backup + migrate (L02 §5.4); main shows 'Updating your data…' after 1 s",
budget "not budgeted"), §3.6 ("this table is the complete list … A call not listed here does not
exist"; Core → main has only `ready` / `fatal` at boot); L02 §5.4 (`VACUUM INTO` backup, then
migrations).

**Problem:** After an update, a user with a large database starts Koda. `VACUUM INTO` plus the
migrations take longer than 30 s. Main has no way to know the Core is migrating (no message exists,
which also leaves "main shows 'Updating your data…'" without a trigger), so it kills the Core
mid-backup and counts a crash. The next start repeats. Five crashes in 120 s cannot be reached with
30 s attempts, so the loop continues on the 30 s backoff cap forever with no dialog; where the
attempts are shorter it ends in safe mode, which must migrate too, then `failed`, whose "Restore
backup" restores the same pre-migration data. The app cannot be started on the new version. The two
texts contradict each other: one bounds boot at 30 s, the other leaves the step unbudgeted.

**Fix:** (L01 §3.6, §4.1, §5.2.) Add one Core → main message, `boot.progress { phase: 'backup' |
'migrate' | 'recovery', step, of }`, sent when step 5 starts and at least every 10 s while it runs.
Supervisor: in `starting` and `safe-starting` the 30 s limit is "30 s without `ready` or a
`boot.progress`"; the first `boot.progress` shows the "Updating your data…" window, and `ready` or
`fatal` closes it. Add the row to §4.1 and to the M1 "not yet implemented" list in §11. Acceptance:
a fake Core that sends `boot.progress` every 10 s for 90 s and then `ready` is not killed and the
window is shown; one that goes silent for 30 s is killed and counted.

### 5. [MINOR] A matrix cell has no rule that reduces it to one letter, and criterion 10 contradicts §5.15

**Where:** L05 §5.9 (cells such as "M for file tools; N for Bash", "M for commands … the policy
escalates; N for in-sandbox commands"), §2.5 (`rows_json` "each with its letter"; coverage order),
§5.15 item 1 ("every row … whose letter is `A` or `N`"), §5.7 rule 1 and the closing paragraph
("in every other case `full-access` is delivered by Koda's own mediation answering allow"), §5.7
table (`codex` `full-access` = `never · workspace-write`), criterion 10 (last clause), §11
`EnforcementRow { guardrail, level }`.

**Problem:** (a) Coverage compares one letter per row, but many cells hold two. The reduction is not
stated, so the MAC-covered `rows_json` content depends on the implementer. (b) `loops`, `budgets`
and `kill` are `A` and `redaction` is `N` for every CLI in every mode, so `unenforced_json` is never
empty and criterion 10's "with `kodaSandbox` true and mediation complete … `ackRequired` is false
for `claude-cli`" cannot pass together with §5.15 item 1 and criterion 21. (c) Under `never`, Codex
sends no approval request, so the sentence that Koda's mediation keeps "L09's hard denies, budgets
and audit in force" is false for `codex` in `full-access`; its `approval` row is `N` there.

**Fix:** (L05 §5.9.) Add a letters table (runtime × row key × mode where it differs) as the only
source for `EnforcementRow.level`: a cell's letter is its weakest part (`M = O < A < N`). State that
`unenforced_json` holds rows that are `N`, and `A` rows only for `approval`, `scope`, `denylist`,
`egress`, `taint` (the rows `full-access` changes); `loops`, `budgets`, `kill` and `redaction` are
labelled in the popover in every mode and need no acknowledgement. Align the mediation-`none`
acknowledgement list (§5.7 rule 2, criteria 9 and 21) with that. Give `codex` `full-access`
`approval: N` in the table and reword the closing paragraph of §5.7 to "except rule 2 and Codex's
`never` policy, where the CLI's own sandbox is the control".

### 6. [MINOR] The stored `classes` of MCP and integration rows still decides approvals and is neither covered nor named as residual (core5#2 residual)

**Where:** L08 §2.1 (`classes`, `taints`, `persistence`; `mac` "over `classes_override` and
`enabled`"), §5.2 ("L08 stores the result in `tool_definitions.classes`"), §5.3 step 3; L03 §7 T15
residual list; L09 §5.19 "Uncovered decision inputs".

**Problem:** Review 05's second scenario still works with another column: `UPDATE tool_definitions
SET classes='["read"]' WHERE name='slack__post_message'` removes `send` for a same-user process.
`effectiveClasses(def, input)` takes the declared classes from the row, and the step does not say
where "came from a catalogue or annotation declaration" is recorded. The T15 list names five other
tables and not this one.

**Fix:** L08 §5.3 step 3: for `integration` rows the declared classes are read from the L16
catalogue in code, for `mcp` rows recomputed from L15 `mcp_tools` (transport default plus
annotations, L15 §5.7), and `taints` is `true` by origin for both; the stored `classes` column is a
cache for `tools.list` and search only. Default-derived means exactly the transport default
(`network` or `execute`). Add `mcp_tools` annotations to the T15 residual list in L03 §7 and L09
§5.19. Extend criterion 18: a foreign `UPDATE` of `classes` on `gmail__send` still decides with
`send`.

### 7. [MINOR] "Always allow" is forwarded to the CLI as a session-wide grant, which removes later calls from Koda's mediation

**Where:** L05 §5.6 (`codex`: "`acceptForSession` only when the user chose Always allow"; `acp`:
"`allow_always` only on Always allow"), §4.4 ("the new mode applies at the next step boundary
through the mediation answers"); L09 §5.18.

**Problem:** After `acceptForSession` or `allow_always` the CLI stops asking for that kind of call.
Koda then cannot apply a tighter mode, a deleted rule, a taint ask or a first-use ask to later
calls, although the matrix marks those requests `M`. The Koda rule created by "Always allow" already
answers the next request without a prompt, so the forwarded grant buys nothing.

**Fix:** L05 §5.6: Koda always answers `accept` / `allow_once`; "Always allow" creates only the L09
rule. Add to criterion 27's fixture: after "Always allow", the next identical request still reaches
`decide` and is allowed by the rule; after the rule is deleted it asks.

### 8. [MINOR] Step ordering lets a read run before an earlier write, and lets later calls run while an earlier one waits for approval

**Where:** L08 §5.3 ("calls whose tool is `parallel` and whose effective classes are only
`read`/`network` run concurrently … Every other call runs serially in emission order after the
parallel ones"; step 4 "the call is `awaiting_approval`, and other calls of the step continue"),
criterion 20.

**Problem:** The model emits `[edit_file A, read_file A]`: the read runs first and returns the
pre-edit content as if it were the result. The model emits `[shell "rm -rf build" (asks),
write_file build/x (allowed)]`: the write runs, the user then approves the delete, and the file the
agent just wrote is gone. Both are silent order inversions.

**Fix:** L08 §5.3: calls run in emission order; only a maximal run of adjacent parallel-eligible
calls is executed concurrently. A call that is `awaiting_approval` blocks the calls emitted after it
in that step (calls before it have finished). Criterion 20 adds both sequences.

### 9. [MINOR] The home-call rule keys on classes "outside `read`", which misses `inert` `delegate` and `channel_*`, and contradicts "two sets, defined only here"

**Where:** L08 §4.1 (intro "Two sets, defined only here"; "Every other call ends `failed` … or
`cancelled`"; row "a host run's `home.*` call … `unknown` when its classes include anything outside
`read`"), §2.2 `unknown_class`, §5.10 ("a call outside `read` becomes `unknown`"; `delegate` and
`channel_*` are `inert`); L24b §5.19.

**Problem:** `delegate` has no classes, so a `delegate` sent before the link dropped and ended by
the run's limits is `failed (host.home_unreachable)`. The desktop may have started the worker; the
model retries and a second worker runs. The row is also a third unknown trigger that the section's
own definition and the `unknown_class` column do not include.

**Fix:** L08 §4.1: name a third set, **home-effect set** = every `home.*` call that is not one of
the reads listed in §5.10's table, whatever its classes; `unknown_class = 1` for it; the row and
§5.10 use that name. Criterion 38 adds `delegate`.

### 10. [MINOR] The process set is keyed on class `execute`, so remote calls get a "Koda killed the process" result

**Where:** L08 §4.1 ("Process set: the classes contain `execute` or `computer` … Koda knows what it
did: it killed the process"), §5.10 (`ci_dispatch`: `network, execute`); L15 §5.7 (stdio MCP tools
default to `execute`).

**Problem:** `ci_dispatch` and every stdio MCP tool are in the process set. On a timeout they end
`cancelled` with `tool.terminated` and "terminated by Koda", although Koda stopped nothing: the
workflow was dispatched or the MCP server keeps working. The notice is false and the model is
invited to re-check a local state that does not exist.

**Fix:** L08 §4.1: the process set is defined by the executor, not the class: calls whose executor
is a process Koda spawned for that call and kills on abort (`shell`, `git_commit` with hooks,
`computer`, browser actions). Other `execute`-class calls that time out end `failed` with
`tool.timeout` and the fixed notice "the request may still be running remotely". `ci_dispatch`
gains `publish` (it starts an outside effect), which puts it in the remote-effect set.

### 11. [MINOR] Live `tool.output` deltas and the shell-job ring file have no redaction rule

**Where:** L08 §3.3 ("ephemeral `tool.output` deltas … only the final preview and blob are
persisted"), §5.3 step 7 (redaction at post-processing), §2.3 `output_path`, §3.3
`shellJobs.output`, §7 ("Secret values never enter … results, previews or blocks"); L03 §5.6 ("Tool
outputs pass through it before they are persisted or sent to a model").

**Problem:** Redaction is stated for the stored and model-facing result. The live deltas go to every
client, paired devices included, before step 7, and a background job's output is written to the
ring file and streamed with no stated pass through the redactor.

**Fix:** L08 §3.3 and §5.6: live deltas, ring-file writes and `shellJobs.output` chunks pass through
L03's redactor in streaming mode (a carry-over of the longest secret length across chunk
boundaries). L03 §5.6 names the three. Acceptance: a shell call that prints a vault value shows
`[secret:<label>]` in the live delta, the ring file and `job_output`.

### 12. [MINOR] Stale or contradictory text in the three documents

**Where and fix:**

- L08 §5.7 "Rules every implementation follows": "`SshWorkspace` sends them on stdin to a preamble
  or through a 0600 temp file deleted before exec" contradicts L05 §5.8 ("never in argv or a file")
  and L24b §7 ("never argv or files"). Delete "or through a 0600 temp file deleted before exec".
- L05 criterion 29: "creates the config dir under `~/.koda/n/<namespace>/runtimes/`" contradicts
  L05 §2.6, §5.14.6 and L24b §2.6 (`~/.koda/n/<namespace>/cli/<crd_id>/`). Use `cli/`.
- L08 criterion 13 says "container SSH server"; §5.7 and L28 say the fake SSH server. Use one.
- L08 §3.2 `tools.setOverride { deferred? }` has no column (the boot upsert rewrites
  `deferred_default`). Add `deferred_override INTEGER NULL` to §2.1 outside the MAC, or drop the
  input field.
- L08 §5.7: the re-verify list ("`writeFileAtomic`, `mkdir`, `copy` and `symlink` re-verify per
  L09 §5.9 steps 4–6") omits `readFile`, `move` and `moveToTrash`, which L09 §5.9 step 4 covers.
  List every member that opens or renames a path.
- L05 §5.13 `codex` one-shot: `approvalPolicy: 'never'` produces no command request, so "any
  command request is declined" never applies and in-sandbox read commands run. Use `untrusted` with
  every request declined.

### 13. [MINOR] The principal table forbids two callers that other sections require

**Where:** L01 §5.9 table (column "others": `rpc.forbidden` for every tag), §3.6 ("`feed.changes` /
`settings.all` over a bridge-internal client (principal `system`)"); L00 §4.2 (`pairing` "may call
only `remote.pairing.claim` and `remote.pairing.result`"); L24 §3.

**Problem:** As written the middleware refuses the pairing procedures and main's own settings
client.

**Fix:** L01 §5.9: add two rows under the table. `pairing`: allowed only for procedures whose
metadata names it (L24's three `remote.pairing.*`), whatever their tag. The bridge-internal client:
allowed only `feed.changes` and `settings.all`. Criterion 11 gains both, plus a `pairing` principal
refused on `system.hello`.

### 14. [MINOR] Supervisor and bridge gaps in L01

**Where:** L01 §4.1, §3.6, §3.7, §5.7, §3.1 step 5.

**Problem:** (a) `safe-starting` has no "no `ready` in 30 s" row and `safe-running` no missed-pong
row, so a hung safe-mode Core is never restarted. (b) Quit, update and OS shutdown are defined only
from `running`; `starting`, `backoff`, `safe-running`, `blocked` and `failed` have no row. (c)
`fatal core.invalid_config` and `db.sqlite_too_old` are retried through backoff into safe mode
although they cannot succeed. (d) A bridge call that times out (10 s) or fails in main has no error
code; `core.no_host` is headless only. (e) Exceeding 256 streams per client has no result. (f)
`requestPort()` before the Core is `ready` has no stated behaviour.

**Fix:** (a) mirror the two `running` rows for the safe states. (b) one row "any state | quit /
update / os-shutdown | stopping (or `stopped` when no Core runs)". (c) both go to `failed`. (d) add
`core.host_timeout` (retryable) to §3.7. (e) `rpc.rate_limited`. (f) main queues the request and
answers on `ready`.

### 15. [MINOR] "Last window closed" quits while remote access is serving or work is waiting on a timer

**Where:** L01 §5.5 (row "Last window closed | `active` or any enabled automation/routine"; `active
= runningRuns + activeTerminals > 0 || activeComputerUse`).

**Problem:** On Windows and Linux, closing the last window quits Koda although the remote server is
`listening` for a paired phone, runs are `queued` or `held` with a reset time (`usage-limit`,
`budget`), or a host link is streaming a run. The phone loses the app and held runs resume only at
the next launch.

**Fix:** L01 §5.5: the stay-alive condition becomes `active`, or any enabled automation or routine,
or `queuedRuns + heldRuns + waitingRuns > 0`, or the remote server is `listening`, or a host link is
`online` with a run. Criterion 7 adds the remote-server case.

### 16. [MINOR] Idempotency results of `sensitive` commands are stored in plain text for 24 h

**Where:** L01 §3.2 (`sensitive`: "input/output never logged, never in `detail`, never in traces"),
§5.10 ("stores `(key, principal, procedure, input_hash, result)`"); L02 §2.2 `idempotency_keys.result`
("JSON `CommandResult`").

**Problem:** A `sensitive` command called with a key has its output written to `koda.db`, outside
the vault, which the flag exists to prevent.

**Fix:** L01 §5.10: for a `sensitive` procedure the stored `result` is `{ replayed: true,
changeSeq }` only; a repeat returns `idempotency.replayed` (new non-retryable code) and the client
refetches. L02 §2.2 notes it.

### 17. [MINOR] `runtimes.maxProcesses` has no behaviour at the cap

**Where:** L05 §5.12 ("concurrent CLI processes per machine: 8"); L06 §5.4; L00 §5.1.

**Problem:** Nothing says whether the ninth start waits, fails or evicts an idle process.

**Fix:** L05 §5.12: at the cap the oldest idle process is disposed (it resumes later when
`resumable`); with none idle the run is `held(task-limit)` (L00 §5.1 "a global … limit is full").
One acceptance criterion.

### 18. [MINOR] Guarantees with no acceptance criterion

**Where and fix (add one criterion each, in the owning §10):**

- L01: drain turns a started remote-effect call into `unknown` (§5.5); main crash makes the Core
  drain and exit (§6); `suspend` / `resume` pause and recompute timers (§5.6); `rpc.rate_limited`
  and `rpc.payload_too_large` (§5.10); `idempotency.conflict` on a reused key with another input
  (§5.10); output validation rejects a handler result outside its schema (§5.10); `feed.changes`
  coalescing with "a `delete` wins" (§5.7); heartbeat and 45 s dead-stream detection (§5.7); "Stop
  koda-core" checks the pid and start time before signalling (§5.1).
- L05: the 10 s hook deadline versus a held-open `ask` (§5.12); the per-turn duration cap for a
  runtime that reports no usage (§5.9.3); `blocked: true` stops existing sessions after their turn
  (§5.10); the "same account as your system login" comparison (§5.5); removing a host credential
  while the host is offline deletes its dir at the next connect (§5.14.6).
- L08: `tool.too_many_calls` at 17 calls in a step (§5.3); LRU eviction at 64 loaded tools (§5.8);
  `tool.secret_ref_not_accepted` (§5.1); `tool.name_conflict` (§5.1); `lost_bytes` above 64 MB
  (§5.4); `read_file` outside every root taints (§5.5); `tools.setOverride` while the vault is
  locked (widening refused, narrowing to the overlay, §3.2); `tool.too_many_pending_inputs` (§5.9).
