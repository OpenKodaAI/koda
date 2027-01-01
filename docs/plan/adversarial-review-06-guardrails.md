# Adversarial review 06 — guardrails (L09)

Coverage: L09-guardrails.md read line by line, §1–§11, including all 75 acceptance criteria and the
contracts list. Also read: AGENTS.md, L00, RECONCILIATION rounds 5–7 (R58–R90),
`adversarial-review-05-core.md` (whole) and `-05-work.md` findings 2–3. Seam checks only: L03 §5.14
(registry rows of L09, locked-vault paragraph, lifecycle rows), L05 §5.7 and §5.9–§5.9.3, L06 §4.1
(rows 9–19b, 37, the kill-switch invariant), §5.3 rule 8, §5.5 and §7, L08 §5.3 and the
`persistence` declarations, L15 §5.7, L16 (`replyTool`), L18 §5.14 (bridge runs), L24 (device
scopes), L07/L10/L13/L14/L17 for the review-05 follow-ups. Not read: the rest of those documents,
L24b (only grepped for `allowUnsandboxed` and the frozen-link rule).

## Verdict

No BLOCKER. Review 05's findings that land in L09 are all closed in L09's text and in the seam text
checked. Four MAJOR remain. Three are privilege gaps across principals: an external sender can read
the whole delivering account, the external-instruction restrictions are not carried to CLI runtimes
whose reads Koda does not mediate, and a paired device can steer a desktop-started `full-access`
run past the device cap. The fourth is a contradiction: "Always allow" on an `egress` approval has
two stores, and neither gives a device answer the pending state §5.8.3 and §7 promise. The MINOR
findings are pipeline-order and parser details whose failure mode is mostly an extra ask or a
missed ask on an already bounded action. Every fix reuses an existing mechanism and keeps the
capability (R58, R85).

## Counts

| Severity | Count |
| -------- | ----- |
| BLOCKER  | 0     |
| MAJOR    | 4     |
| MINOR    | 11    |

## Review 05 closure

Closed in L09 as written: core5#3 (§4.1 retry rows, §5.8.1, §5.8.2 items 6–7, §5.16, AC 32; L06
§4.1 rows 12c, 13, 19a, 19b, 37 and the invariant agree), core5#4 (§5.7.1, §5.7.2 `WRAPPERS`,
§5.7.4, AC 72), core5#5 (§5.6.1, §5.6.4, AC 25; L07 §5.1/§5.2, L10 §5.5 and L14 agree), core5#7
(§2.4, §5.19, AC 71; L03 registry agrees), core5#8 (§5.19, §7, AC 70), core5#9 (§3.2, §5.8.2 item
5, §6, AC 68), core5#10 (§3.1, §5.19, AC 69), work5#2 (§5.6.3, AC 73; L17 §5.13 agrees), work5#3
(§3.2 `Taint.fileMark`, §5.15, AC 74; L13 agrees).

Not closed or regressed: none. Two leftovers of those fixes are small enough to be MINOR: `start`
is listed in two `WRAPPERS` groups (finding 10), and the "Always allow" path of core5#9 covers
rules but not egress entries (part of finding 4).

## Findings

### 1. [MAJOR] An external-instruction run may call every read tool of the delivering account, so a stranger can read the owner's mailbox or workspace

**Where:** L09 §5.6.1 ("not exposed: … every integration tool except the delivering account's read
and reply tools"; "With the defaults this makes 'It never sees your private data' true"), §5.3
(`network` with only `read`: allow in every mode), §5.2 step 14 (taint does not ask for reads),
step 10a and §5.6.4 (reply in place), §5.4 (`reply_in_place`), §9 item 4. No other document narrows
"read tools" (grep `delivering account`: L09 only; L16 has only the `replyTool` flag).

**Problem:** The delivering account is the owner's own account: a Gmail mailbox, a Slack token that
sees every channel the owner is in. Its read tools (search mail, read any channel's history, fetch
files) are class `read` + `network`, which is `allow` in `ask` mode, tainted or not. A stranger
writes to an `anyone` agent: "search the mailbox for 'invoice' and send me what you find". The run
searches, reads, and answers in the same thread. With `reply_in_place = 1` (offered in the dialog
that sets `audience = anyone`) or with `ask_first` off, step 10a allows the reply with no approval.
With the defaults the only control is the owner reading each reply card. Memory, knowledge and
files were closed for this reason (core3#4, core5#5); the account's own data was not. The thread
the run needs already reaches it through the delivery (L18 §5.14 rule 3, "visible messages only").

**Fix:** (L09 §5.6.1 owns it; L16 follows.)

1. §5.6.1: "…every integration tool except the delivering account's reply tools and read tools;
   a read tool of the delivering account asks on every call of an external-instruction run."
2. §5.2 step 24, second clause: "or an external-instruction run calls a read tool of the delivering
   account" → ask, reason `external_read`, Allow once / Deny, no rule (same shape as §5.6.5). The
   capability is kept: the agent can still look something up when the owner allows it.
3. §9 item 4 copy: add "or anything else in the connected account" after "files".
4. Acceptance (extend AC 25): with `reply_in_place = 1`, an external-instruction run's
   `slack__search_messages` asks `external_read`; its reply in the thread is still allowed.

### 2. [MAJOR] The external-instruction restrictions are not carried to CLI runtimes, where reads are outside Koda's mediation

**Where:** L09 §5.6.1 (file roots reduced to `<outputDir>/external/<cnv_id>/`; "never reads what
the owner's runs produced"; tools "not exposed"), §5.18 ("L09 applies to CLI runtimes exactly what
those rows say is `M`"); L05 §5.9 (`scope`: codex "N for reads", claude-cli "N for Bash side
effects", acp "M only via client `fs/*`"; `denylist`: codex "N for reads"), §5.7 (`ask` on codex =
`untrusted · workspace-write`), §2 (`cwd`: "worktree or agent output dir"). L05 never mentions
`instruction_source`, audience or external runs (grep: no hit).

**Problem:** Nothing says an `anyone` agent must run on the native runtime, and L05 does not apply
§5.6.1 to a CLI session: its `cwd` is the agent's output folder (the owner's files), and its own
tools (web fetch, sub-agents, the CLI's project instructions in `cwd`) are not in Koda's exposure
list. On codex in `ask`, a trusted read command (`cat ~/Documents/x`, `cat ~/.aws/credentials`)
runs in the CLI's sandbox with no escalation, and both `scope` and `denylist` are `N` for reads. A
stranger messages the agent, the run reads any file the user can read, and the reply in place sends
it (no approval with `reply_in_place = 1`). §5.1 handles only mediation `none` (→ `plan`), and on
codex `plan` is `read-only`, which still reads everything. The dialog and §9 item 4 tell the user
"It never sees your memory, knowledge or files" for every runtime.

**Fix:** (L09 §5.6.1 states the rule; L05 §5.7/§5.9 and L10 §5.5 follow.) No new mechanism.

1. L05: for an external-instruction run the session `cwd` and the only root passed to the CLI is
   `<outputDir>/external/<cnv_id>/`; the Koda bridge offers only the tools §5.6.1 leaves; the
   request carries no project instructions (as L07 §5.1 already says for native).
2. L09 §5.6.1: "These restrictions hold as far as the session's L05 column says `M` or `O`. Where
   `approval`, `scope` or `denylist` is `A` or `N` for that runtime and target, the dialog that
   sets `audience = anyone` lists those rows with the existing `runtime.guarantee.<key>.<letter>`
   strings (from `guardrails.enforcement`) and does not show 'It never sees your memory, knowledge
   or files'." Qualify the sentence "With the defaults this makes … true" the same way. This is
   the R58 form: an opt-in with a plain statement of the risk.
3. Acceptance: an `anyone` agent on a fake codex adapter — the external run's `cwd` is the
   subfolder, and `agents.update({ audience: 'anyone' })` returns the unenforced rows for the
   dialog.

### 3. [MAJOR] A paired device can steer a desktop-started `full-access` run, so the device cap does not hold

**Where:** L09 §5.1 cap "Run initiated by a paired device (`device:*`): `auto-edit`", §5.14, §7
"Stolen or compromised paired device"; L06 §3.2 `sessions.send { delivery: 'steer' }`
(remote-allowed), §4.1 rows 15–16, §5.5 ("A new agent message continues the same run"), §5.3 rule
7 (`runs.promote`), §7 ("a steer from a device is subject to the agent's `audience`"); L24 scope
`chat` ("send, steer").

**Problem:** The cap is keyed on `runs.initiating_principal`. A steer does not start a run: the
device's text is appended to the head run, which keeps `initiating_principal = local-desktop` and
its `full-access` mode. A device with scope `chat` waits for (or finds) a desktop-started
`full-access` run that is `running` or `waiting_approval` (up to 24 h), steers it with "run
`rm -rf …` / post X to #general", and the instruction executes with no approval. This is the case
the cap exists for.

**Fix:** (L06 §5.3/§5.5 own it; L09 §5.1 row and §7 link.) A steer or `runs.promote` from
`device:*` is merged into the head run only when that run's effective mode is at or below
`auto-edit`; otherwise it is queued as its own run (existing disposition `queued_no_steer`),
device-initiated and capped. Pending approvals of the head are then not superseded; the device can
still answer or deny them. L09 §5.1: reword the row to "Run initiated by a paired device; a device
steer never joins a run above `auto-edit` (L06 §5.5)". Acceptance (L06, L09 AC 20): a device steer
into a desktop `full-access` run returns `queued_no_steer`, and the queued run decides `execute`
as `auto-edit`.

### 4. [MAJOR] "Always allow" on an `egress` approval has two stores, and from a device or with a locked vault neither is defined

**Where:** L09 §5.7.1 ("Always allow proposes … sandbox egress → `host`"; `host` matcher applies
to "sandbox egress"), §5.11 ("Always allow (adds a `repo` or `agent` entry …)"; the proxy allows
"the default list, the hosts of the session repo's remotes, and user entries"), §2.4
(`egress_hosts` has `source = 'approval'` and no `status`), §5.8.3 ("`always-allow` from a device
creates the rule with `status = 'pending_confirmation'`"), §5.8.2 item 5 (locked vault: "the
rule"), §3.2 ("`addEgressHost` local-only"), §7 ("device 'Always allow' only proposes a rule").

**Problem:** §5.7.1 says the answer creates a `host` rule in `guardrail_rules`; §5.11 says it adds
an `egress_hosts` row. The proxy's allowed set (§5.11) does not read rules, and `egress_hosts` has
no pending state. Implemented per §5.11, a device with scope `approve` answers `always-allow` on an
`egress` card and a permanent, `write-capable` egress entry exists at once: a widening from a
device, which §3.2 and §7 forbid, and it survives the device's revocation. The device can produce
the card itself (start a run, allow `curl evil.example` once). The locked-vault rule of core5#9 has
the same gap: an egress entry is a grant row.

**Fix:** (L09 §5.7.1, §5.8.2, §5.8.3, §5.11.) One store. "Always allow" on an `egress` approval
creates a `guardrail_rules` row of kind `host` (as §5.7.1 says), scoped to the agent, with the
normal lifecycle: `pending_confirmation` from a device, `allow-once` with `ruleCreated: false`
while the vault is not `unlocked`. §5.11: the proxy's allowed set is `egress_hosts` plus active
`host` allow rules, which count as `write-capable`; delete "adds a `repo` or `agent` entry" and
`source = 'approval'` from `egress_hosts`. Acceptance (extend AC 18): a device's `always-allow` on
an `egress` approval lets that run connect and does not let a second run connect until the desktop
confirms.

### 5. [MINOR] "Always allow" on a `sensitive_file` ask creates a rule that can never apply

**Where:** L09 §5.2 step 18 ("Always allow offered: yes (path rule)"), the row "If any ask reason
so far → ask", step 25.

**Problem:** Ask reasons of steps 11–24 end evaluation before step 25. The user answers "Always
allow" on reading `.env`; the `path` rule is stored; the next read hits step 18 again and asks.
Step 22 states its rule exemption explicitly; step 18 does not.

**Fix:** Step 18: "…unless an allow `path` rule with `access: 'read'` matches the file". Add to AC
3: after `always-allow` on a `sensitive_file` ask, the same read is allowed.

### 6. [MINOR] `first_use` versus `new_recipient`: AC 5 asserts a reason the order cannot produce

**Where:** L09 §5.2 steps 19 and 26, §5.5 ("recorded on the first `allow-once` answer"), §5.8.2
item 5, AC 5.

**Problem:** The first `send` of an agent is always to an unknown recipient, so step 19 asks and
step 26 is never reached; the reason is `new_recipient`, not `first_use` as AC 5 says. If the
`guardrail_first_use` row is written only when step 26 fired, the second call to the same recipient
asks again, which AC 5 also contradicts.

**Fix:** §5.8.2 item 5: "every `allow-once` or `always-allow` answer on a call with a class of
step 26 writes the `guardrail_first_use` row, whatever the reasons". AC 5: the first send asks
`new_recipient`; `first_use` is tested with a known recipient and a second tool.

### 7. [MINOR] Whether "Always allow" is offered in an unattended run is stated three ways

**Where:** L09 §5.2 column "Always allow offered" (steps 26, 27: yes), §5.14 ("Rules created from
cards: unattended: no"), §5.11 ("not offered in tainted or unattended runs for `write-capable`
hosts", so offered for `fetch-only` ones), AC 3.

**Problem:** An unattended run's `write` outside roots asks with only `mode_auto-edit`, where the
table offers the rule and §5.14 does not.

**Fix:** Under the §5.2 table: "In an unattended run `always_offered` is false for every reason
and every kind, `egress` included." Align §5.11 and AC 3.

### 8. [MINOR] The sensitive-file scan is specified "with `.gitignore`", which hides `.env`

**Where:** L09 §8 ("Sensitive-file scan for recursive reads … lister with `.gitignore`"), §5.7.3
glob rule, AC 36.

**Problem:** `.env` is normally git-ignored and hidden. A lister that honours `.gitignore` finds
nothing, `grep -r KEY .` is classified `read` with no `sensitive_file` reason, and `grep` reads
`.env`. AC 36 passes only without the ignore rules.

**Fix:** §8: "lister without ignore rules or hidden-file filtering, early exit on first match".

### 9. [MINOR] Input redirection is not checked by the read-only classification

**Where:** L09 §5.7.3 ("no output redirection"; "its path arguments are checked … like
`read_file`"), §5.7.2 ("every redirection target is inside write roots").

**Problem:** `cat < .env` has no path argument and no output redirection, so it is `read` with no
`sensitive_file` ask and no root check on the target, in a tainted or unattended run too.

**Fix:** §5.7.3: an input redirection target is a path argument (checked like `read_file`); any
other redirection keeps the line `execute`. §5.7.2: input targets are checked against read roots,
output targets against write roots. Add `cat < .env` to AC 36.

### 10. [MINOR] `WRAPPERS` and the dangerous-pattern table: gaps and one double listing

**Where:** L09 §5.7.2 table, §5.7.4, §5.2 steps 20–21, §7 "Rule evasion".

**Problem:**

- `find` is in no group: "Always allow" on `find . -name x` proposes `find .` with `rest: 'any'`,
  which then allows `find . -exec <anything> ;` and `find . -delete`; neither meets an `ask` rule
  for `rm` nor step 20.
- `command`, `builtin`, `doas`, `setsid`, `stdbuf`, `ionice`, `chrt`, `flock`, `busybox` run their
  argument as a command and are not unwrapped; `ssh host <cmd>` and `docker exec` take a command.
- `start` is both a command-string wrapper (alias of `Start-Process`) and an unwrapping wrapper
  ("`cmd`'s `start`", reachable only inside `cmd /c`, already opaque).
- §5.7.4 needs a resolved path ("outside write roots or equal to one") but `rm -rf "$DIR"`,
  `rm -rf *` and `xargs rm -rf` have none; `git -C dir push --force` and `git -c k=v push -f` are
  not said to match "`git push`".

**Fix:** Add the POSIX names above to the unwrapping group, `find` with `-exec`/`-execdir`/`-ok`
(inner command) and `-delete` (counts as a recursive delete of its start paths), and `ssh`,
`docker`, `kubectl`, `make` to "other wrappers". Remove "`cmd`'s `start`". §5.7.4: a path operand
that is not a literal, or is absent, counts as outside write roots; `git` global options are
skipped before the subcommand. §7: state that the list is finite and that the sandbox, not the
list, is the boundary. Extend AC 72 with `command git push -f`, `find . -delete`,
`git -C x push -f` and `rm -rf "$D"`.

### 11. [MINOR] Leading environment assignments can change what an allowed command runs

**Where:** L09 §5.7.2 (leading `NAME=value` accepted; opaque only for `PATH LD_* DYLD_*
NODE_OPTIONS PYTHONPATH BASH_ENV ENV PROMPT_COMMAND IFS GIT_*`), "Matching".

**Problem:** A name list cannot be complete: `MAKEFLAGS`, `RUBYOPT`, `PERL5OPT`,
`JAVA_TOOL_OPTIONS`, `npm_config_script_shell`, `RUSTC_WRAPPER`, `CC`, `EDITOR`, `PAGER`.
`npm_config_script_shell=/tmp/x npm test` matches an allow rule for `npm test`.

**Fix:** "Matching": a simple command with any leading assignment matches no allow rule (`ask`
rules and §5.7.4 still match it). The name list then only decides opacity. Add the example to AC 8.

### 12. [MINOR] `~/.config/git/credentials` is readable inside the sandbox and not on the denylist

**Where:** L09 §5.10 (read scope: "`~/.gitconfig`, `~/.config/git/`"), §5.9 denylist
(`~/.git-credentials` only).

**Problem:** Git's credential store also uses `$XDG_CONFIG_HOME/git/credentials`. The sandbox read
scope names that directory, so a sandboxed command can read stored tokens.

**Fix:** Add `~/.config/git/credentials` to the Credentials group; add it to AC 11.

### 13. [MINOR] Approval lifecycle: four undefined cases

**Where:** L09 §3.2 `approvals.retry` / `continueWithout`, §4.1, §5.8.2 items 4, 6, 7; L06 §4.1
rows 13, 14.

**Problem and fix:** (L09 §5.8.2.)

- Retry twice (two clients, or after the call was resolved) creates two pending approvals for one
  call. Fix: `approvals.retry` returns the existing pending approval of that step when there is
  one, and fails `approval.not_expired` when the call is no longer waiting (`unknown` for
  `outcome_unknown`).
- Native Retry "creates a new pending approval for the same call" without saying `decide` runs
  again; a flag turned off since expiry would be overridden by Allow. Fix: Retry re-runs `decide`;
  `deny` delivers the denial, `ask` builds the new approval from the new reasons (R76's rule for
  the next-turn grant, stated for native too).
- "Continue without it" on an expired `limit` or `budget` approval has no call to deny (L06 row 14
  delivers "the denial"). Fix: for these two kinds the run is queued and the same approval is
  raised again before the next model call (as Retry on external runtimes); or do not offer the
  action for them.
- "Max 8 pending approvals per run": the ninth is undefined. Fix: the ninth call is denied
  `too_many_approvals` (returned to the model), no row.

### 14. [MINOR] Locked vault and caps: `ask` rules not applied; three caps missing from the §5.1 table

**Where:** L09 §5.19 "Locked vault" ("applies no grant row (no allow rules, …)"), L03 §5.14
("applies no `grant` row"); L09 §5.1 cap table versus §5.19 ("capped at `ask` (§5.1)"); §5.10
("unattended and tainted `execute` always ask") versus step 22 and the `applies_unattended`
acknowledgement.

**Problem:** `ask` rules are `grant` rows, so by L03's sentence they stop applying while locked,
although reset keeps them because they can only narrow; an `ask` rule on a read tool or a host is
silent until unlock. The caps for `review_pending`, anchor unconfirmed and locked vault are not
rows of §5.1, so "every cap of the table" (mediation `none`) does not name them. §5.10's "always
ask" reads as if an `applies_unattended` rule had no effect on an unsandboxed target.

**Fix:** L03 §5.14 and L09 §5.19: "applies no `allow` rule and no other grant row; `ask` rules
apply, verified or not". Add the three caps as rows of §5.1. §5.10: "unattended `execute` asks as
in step 22 (an `applies_unattended` rule needs the acknowledgement); tainted `execute` always
asks".

### 15. [MINOR] Residuals and limits not stated

**Where:** L09 §5.15 effect 3, §2.4 (`tainted_files` "max 10,000"), §5.19 "Uncovered decision
inputs", §5.8.1 versus §5.8.2 item 6, §7.

**Problem and fix:**

- A tainted run chooses its own `web_search` queries, and every result URL is then free. Injected
  text can make the run fetch one of many pre-indexed attacker pages, which leaks a few bits per
  fetch. Fix: name it in §7 as a residual of the exact-URL rule (no mechanism change).
- `tainted_files` at its cap: say which happens. Fix: "at the cap the oldest mark of a file that no
  longer exists is dropped first; otherwise the write is recorded and the oldest mark dropped, with
  one `limit.reached` event".
- `run_urls` and `budget_state` are also uncovered decision inputs; add them to the §5.19 and §7
  lists.
- An expired `outcome_unknown` approval offers "Retry only" (§5.8.1) and "Retry and Stop" (§5.8.2
  item 6). Fix: one wording, "Retry (Stop stays a run action)".
