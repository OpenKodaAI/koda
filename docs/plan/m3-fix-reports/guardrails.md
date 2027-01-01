# adv-m3 guardrails fixes: fixer report (verbatim)

## Report: adv-m3 guardrails fixes

**Branch:** `worktree-agent-a7d5b68d415d8bf09`. It has 27 commits on top of `cc3c193`, all committed. Nothing was pushed or merged.

**Attribution:** every commit ends with `Co-Authored-By: Claude Opus 5.5 …` plus the Claude-Session line. I used that because the system attribution reminder said to and overrides other attribution instructions. Your brief asked for "Claude Fable 5.2". If you need that wording, the 27 messages must be reworded (amend/rebase), which means rewriting history, and you told me not to do that, so I left it to you.

### Findings

| #                              | Status                                                                                                                                                                                                                                                                   | Proving test                                                                                                                                  |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 `$'…'`                       | fixed                                                                                                                                                                                                                                                                    | `guardrails/argv/differential.test.ts` (64 rows; bash readings checked live for the report's lines)                                           |
| 2 `${…$()}` / rest any         | fixed: opaque word, and allow-rule fixed args must be literal                                                                                                                                                                                                            | differential.test.ts                                                                                                                          |
| 3 + tools #3 shell `env`/`cwd` | fixed: facts → `withCallEnv`; a cwd outside the read roots counts as a read outside them; `child-env` keeps Koda-set vars                                                                                                                                                | `compose/guardrails-pipeline.test.ts` (shell block), `service/call-facts.test.ts`, `secrets/child-env.test.ts`                                |
| 4 no facts in production       | fixed: `tools/pipeline/decision-facts.ts` builds them in prepare; when facts are absent (the retry path) they are derived strictly from the args; approval kind comes from the reasons; `dir/**` is proposed                                                             | `compose/guardrails-pipeline.test.ts` covers steps 4, 5, 15, 17, 18, 20, the CI execute class and the proposal, all through the composed Core |
| 5 win32 cap                    | fixed: cap applies when there is no active sandbox and no acknowledgement; step 22 needs an acknowledged target                                                                                                                                                          | `service/policy-context.test.ts`                                                                                                              |
| 6 git redirection              | fixed: `commondir`/`gitdir`/`worktrees/*` and the `.git` file are write-denied. On Linux an absent redirect file is removed by an inotify watcher (bwrap's placeholder breaks git; verified). Koda's git calls get `-c core.fsmonitor=false -c core.hooksPath=/dev/null` | `sandbox/sandbox.posix.test.ts` (real bwrap), `profile.test.ts`                                                                               |
| 7 path-qualified programs      | fixed (`base` field)                                                                                                                                                                                                                                                     | differential.test.ts                                                                                                                          |
| 8 read-only operands           | fixed: glob base, find options, `-L`, attached values, long-option prefixes, realpath, `..` folding, `date -f`                                                                                                                                                           | differential.test.ts + `argv.test.ts`                                                                                                         |
| 9 step 18 first-only           | fixed                                                                                                                                                                                                                                                                    | argv.test.ts                                                                                                                                  |
| 10 profile too wide            | fixed: system dirs denied for read; nested instruction files denied (Linux: existing ones bound read-only, new ones removed at command end); library dir and bridge sockets read back                                                                                    | sandbox.posix.test.ts, profile.test.ts                                                                                                        |
| 11 private dialer              | fixed: full SSRF set, own interface addresses, embedded v4                                                                                                                                                                                                               | `egress-proxy/server.test.ts`                                                                                                                 |
| 12 kill switch                 | fixed (`finally` around abort; persist tracked separately and retried)                                                                                                                                                                                                   | `kill-switch.test.ts`                                                                                                                         |
| 13 file taint / URLs           | file marks fixed (`Taint.fileWritten` from write_file/edit_file). `recordUrl` from user messages is **deferred to engine**; it fails closed (asks)                                                                                                                       | `module.test.ts`, guardrails-pipeline.test.ts                                                                                                 |
| 14 whole-program proposal      | fixed: exact argv when there is no positional arg; interpreters matched by pattern                                                                                                                                                                                       | argv tests                                                                                                                                    |
| 15 run facts                   | fixed: strict principal and instruction source; narrower mode; tempDir; step 8 storage live. Delegation/origin caps deferred to M7 (no such runs exist yet)                                                                                                              | `compose/guardrails-storage.test.ts`                                                                                                          |
| 16 loop limits                 | fixed: a run that was never begun throws                                                                                                                                                                                                                                 | `limits.test.ts`                                                                                                                              |
| 17 dangerous gaps              | fixed: GNU abbreviations, piped/wrapped shells, pwsh Unicode dashes, smart quotes opaque                                                                                                                                                                                 | differential.test.ts                                                                                                                          |
| 18 AC coverage                 | fixed: `guardrails/acceptance.test.ts` maps 48, 49, 52–58, 60–64, 66, 74–77, 79–81 to a test or a milestone (M4/M7/M9/M10). `KODA_REQUIRE_SANDBOX=1` makes the real-sandbox suite fail instead of skip                                                                   | acceptance.test.ts                                                                                                                            |
| 19 partial rule match          | fixed: every target kind must be covered; no rule allows a delete; step 5 covers redirects                                                                                                                                                                               | `decide/rule-match.test.ts`                                                                                                                   |
| 20 Host header / name grammar  | fixed                                                                                                                                                                                                                                                                    | `egress-proxy/http-head.test.ts`                                                                                                              |
| 21 wildcard egress             | fixed (`hostClass`). `repoId` stays null until L20 (M6)                                                                                                                                                                                                                  | module.test.ts                                                                                                                                |
| 22 case-insensitive guard      | fixed                                                                                                                                                                                                                                                                    | covered by existing workspace guard tests                                                                                                     |
| 23 checked-fs                  | fixed: deleted; `countEntries` moved to `paths/count.ts`; AC 11/12/13 rewritten against `LocalWorkspace`                                                                                                                                                                 | `paths/paths.test.ts`                                                                                                                         |
| 24 late answer                 | fixed: the compare-and-set checks `expires_at`                                                                                                                                                                                                                           | `approvals.test.ts`                                                                                                                           |
| 25 minors                      | fixed: automation-scoped rules, token cap on priced calls, XDG/APPDATA/snap/flatpak denylist, CONIN$ etc., cache preparation hardened                                                                                                                                    | `module.test.ts`, `budgets.test.ts`, `paths/denylist.test.ts`, `sandbox.test.ts`                                                              |

### Decisions (R-row form)

- **R-g1** (#1, #2, #3): anything the lexer can't read exactly is opaque. Only a plain parameter (`$NAME`, `${NAME}`, `${#NAME}`, `${1}`, `${@}`) is non-literal but readable; `${x:-a}` is now opaque, which is stricter. The opaque-assignment list is extended. Out-of-band `env` counts as leading assignments. Spec: L09 §5.7.2.
- **R-g2** (#7): every name check reads the basename; allow rules still match the program as written; a path-qualified program is never read-only. §5.7.2.
- **R-g3** (#14): with no positional argument, propose the exact argv with `rest: 'none'`. Interpreters are added to OTHER by pattern; npm, yarn, go and cargo are not added, so AC 8's `npm test` rule is kept. §5.7.1, §5.7.2.
- **R-g4** (#4): facts come from the ToolSpec in prepare; without facts, `decide` derives them strictly. §5.1.
- **R-g5** (#19): a call is allowed by rules only if every target kind it has is covered. No rule allows a delete until the contract adds path `access: 'delete'` (contract request in §11).
- **R-g6** (#6): Linux can't deny creation of an absent file without breaking git, so absent redirect files are watched and removed instead. A new `.git` in a root that had none is a stated residual (§7), because denying it would block `git init`.
- **R-g7** (#10): non-toolchain system dirs are denied for read. `/home`, `/root` and `/Users` stay readable: denying them broke the library's `apply-seccomp`, and other users' homes are protected by permissions anyway. Linux removes new nested instruction files when the command ends (§5.10, §7).
- **R-g8** (#15): unknown principal reads as `device:unknown`, unknown source as `external`; the mode is min(run, conversation).
- **R-g9** (#16): a run without counters throws `core.internal` rather than looping on approvals.
- **R-g10** (#25): unpriced tokens past `limit_tokens` make priced calls ask too (§5.13).

### Edits outside my directories (each in its own commit)

- `tools/pipeline/pipeline.ts` (one line), `record.ts` (approval kind), `prepare.ts`
- `tools/ports.ts`, `tools/module.ts`, `tools/files/common.ts`, `tools/files/write.ts` (#13)
- `api/compose/runner.ts` (the `fileWritten` adapter), `runner-tools.ts` (#22)
- `api/compose/sandboxed-shell.test.ts`, `sandbox-without-rg.test.ts` (test env shape and read root)
- `settings/host-sources.ts` (git hardening flags)
- `docs/spec/logic/L09-guardrails.md`

### Requests to the other fixers

- **CI fixer:** set `KODA_REQUIRE_SANDBOX=1` on the linux-ci and macos-ci jobs once bwrap starts on the runner.
- **CI fixer, macOS:** the new read denies (`/private/var/folders`, `/private/tmp`) and the Seatbelt redirect/nested-glob denies were verified on Linux only. The posix suite must pass on macos-ci.
- **Engine:**
  - `driver.ts` never calls `limits.beforeToolCall`, so the identical-call limit / `repeated_call` (AC 29) is not enforced in production.
  - `afterToolCall`'s `approval` verdict (consecutive failures) is ignored.
  - `runningMs` is not seeded after a restart.
  - `recordUrl` is not fed from user messages.
  - `call-approvals.decideAgain` should pass prepared facts; the strict derivation covers it meanwhile.
- **Tools/integrity:** `workspace/local/verified.ts` answers `outside_scope` where §5.9 step 4 says `scope_race` for a handle that left scope. The AC 12 test accepts both for now.

### Strings

None added.

### Possibly still exploitable

- **Linux:** brief windows before the git watcher and the end-of-command sweep act. During them, an absent `commondir` or a new nested instruction file can exist while the command runs (until the watcher removes it for `commondir`, until the end-of-command sweep for nested files).
- A new repository a sandboxed command creates in a write root (its own config and hooks), stated as a residual.
- The library bridge-socket name pattern (`claude-http-*.sock`) is an internal of the library. The network tests fail if it changes.
- Integration facts (recipient, protected record, borrowed grant) arrive with their tools in M4/M5/M7.

### Checks (last lines)

- `pnpm check`: Test Files 470 passed (470); Tests 3701 passed | 3 skipped (3704); exit 0
- `pnpm format:check`: "All matched files use Prettier code style!"
- `pnpm test:contract:real`: Test Files 25 passed (25); Tests 188 passed | 29 skipped (217); exit 0
