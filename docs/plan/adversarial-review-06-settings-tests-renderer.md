# Adversarial review 06 (settings, performance, tests, renderer) — L26, L27, L28, L30

## Coverage

Read line by line, acceptance criteria and §11 included: L26 (612 lines), L27 (235), L28 (460), L30
(784), L00, RECONCILIATION Round 6 and Round 7 (R72–R90), review 05-edge finding 15. Read for seams
only: L01 §3.3, §5.4, §5.10, §5.13; L03 §5.4, §5.14; L04 §3, §5.5; L05 §5.14.2; L06 §4.1, §6.1, §6.2;
L09 §2.4, §2.5, §3.2; L18 §2.6, §5.2; L21 §3; L22 §5; L24 §8; L24b §5.31. The settings-key sweep was
mechanical: every backticked dotted name beside "setting", "default" or "range" in L01–L30 was
compared with L26 §5.1, and every procedure named in L30 §5.3 and §5.9 was looked up in its owner.
Checked against the code where the text makes a claim about it:
`src/renderer/src/features/settings/lib/settings-store.ts`,
`src/renderer/src/services/transport/index.ts`.

## Verdict

No blocker. The registry is in step with the rest of the spec: the sweep found no key used elsewhere
that is missing from L26 §5.1 and no default or range that differs (L02, L04, L06, L08, L09 §2.5,
L11, L18, L20, L21, L23, L24, L24b, L25 all agree). Telemetry is gone, crash upload is an explicit
opt-in, onboarding tests a real connection through the Secure Form. Three things need a decision
before M1. The renderer reports a command as failed when it was sent and the link took more than
5 s to return, although the Core may have committed it (finding 1). The mock Core is kept out of
the desktop bundle only from M10, while L28 gates it at M1, and until then a desktop window whose
preload did not load runs on mock data (finding 2). `settings.reset` has no per-key policy, so it
deletes `guardrails.*` rows and policy-`S` keys outside the covered-write rules of R74/R89
(finding 3). The rest is alignment: two end-to-end scenarios still describe superseded behaviour
(S2, S18), two budgets have no measurement, and several names differ between documents.

## Counts

| Severity | Count |
| -------- | ----- |
| BLOCKER  | 0     |
| MAJOR    | 3     |
| MINOR    | 13    |

## Review 05 closure

| Review 05 item                                               | State                                                                                                                                                   |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| edge5#15 — L28 S17 headline "no double firing"               | Closed. The headline now reads "Host autonomy: enable 'Run on its own' …"; S17a and S17b carry the two assertions. One leftover reference in finding 16 |
| core5#1, core5#2 as restated in L26 §2.1, §7, #24 (R89)      | Closed in L26: overlay `guardrail_narrowings` for narrowings while locked, never signed as found, import takes the narrower value                       |
| core4#14 as restated in L30 §5.10.1 and L26 #22 (legacy map) | Open in two details: findings 6 and 7                                                                                                                   |

Nothing regressed.

## Findings

### 1. [MAJOR] A command that was sent and then lost its connection is reported as failed after 5 s, although the Core may have applied it

**Where:** L30 §4.2 rows "`sent` | `KodaError` retryable, first attempt, connection dropped →
`optimistic`" and "`optimistic` | transport not `ready` for 5 s → `rolled-back`; toast
`common.offline_action_failed`"; §4.1 "PWA … queues nothing … The desktop targets keep the 5 s
optimistic window"; §6 "retryable ones retried once after reconnect"; §10 #10; L01 §5.4 ("Commands
that carried an `idempotencyKey` are retried once automatically after hello … the Core returns the
stored result if the first attempt had committed").

**Problem:** the 5 s window was written for a command that has not left the renderer. The state
machine sends a command that already left back to the same `optimistic` state, so the same timer
applies to it. Scenario: the user sends a message (`sessions.send`), or answers an approval with
allow, or runs `code.push`; the Core commits and crashes before the reply (or the dev-attach or PWA
socket drops). L01's target for the restart is 3 s at p95, so one restart in twenty is slower, and a
restart with a migration, a supervisor backoff or a WebSocket backoff (0.5–15 s) is longer than 5 s.
At 5 s the renderer restores the inverse, shows "action failed", and the command is `done`: §5.5
step 3 has nothing pending to resend, so the stored result is never fetched. The Core has the
message and the run; the user is told it failed and sends it again under a new key, which starts a
second run or a second push. On the PWA the case is undefined: §4.1 says it queues nothing and has
no window, §4.2 says the in-flight command returns to `optimistic`. §10 #10 tests only the fast
reconnect.

**Fix (L30):** separate "never sent" from "sent, outcome not known".

- §4.2: replace the row "`sent` | retryable, first attempt, connection dropped → `optimistic`" by
  "→ `unconfirmed`: the patch stays, no timer". Add rows: "`unconfirmed` | hello ok, same
  `instanceId` and `dataEpoch` → `sent` (the same key, once; L01 §5.4)"; "`unconfirmed` | hello with
  another `instanceId` or `dataEpoch` → `rolled-back` without a toast (§5.5 step 1)"; "`unconfirmed`
  | the resend fails → `rolled-back` as today". The 5 s row keeps its text and applies only to a
  command that was never sent.
- §4.1 PWA paragraph: add "A command already sent when the socket closed is `unconfirmed` and is
  resent once after reconnect, as on the desktop; only new commands are rejected at once."
- §6 row "Command fails": "a sent command whose connection dropped stays pending until the link
  returns, then is resent once with the same key".
- §10: add "A command whose port closes after it was sent, with the reconnect taking 8 s, shows no
  failure toast, is resent once with the same `idempotencyKey` after hello and ends `confirmed` with
  the Core having applied it once (desktop and PWA)."

### 2. [MAJOR] The mock Core is excluded from the desktop bundle only from M10, L28 gates it at M1, and until then a desktop window without its preload runs on mock data

**Where:** L30 §5.1 ("Until M10 the target is detected at run time: `desktop` when the preload's
`window.koda` exists, `web` otherwise"; rule 1 "Until M10 the mock Core is a separate chunk loaded
with a dynamic import only when `window.koda` is absent … From M10 … CI asserts the string
`KODA_MOCK_CORE_SENTINEL` … is absent from `out/renderer/**`"); §10 #1 "(From M10.)"; §5.12
(`__KODA_TARGET__` rows marked "(M10)"); L28 §5.4 "Bundle checks after `build` and `build:web` … the
desktop renderer and PWA bundles contain no `KODA_MOCK_CORE_SENTINEL` … Exit gate of M1 (L00 §8) and
required on every push afterwards"; L00 §1 principle 6 ("nothing is mocked in the desktop build").

**Problem:** two defects with one cause.

1. Contradiction. A dynamic import in shared renderer code is emitted as a chunk by the
   `electron-vite` renderer build, so from M1 to M10 `out/renderer/**` contains the sentinel. L28's
   M1 exit gate fails on every push, or is not run, in which case the guarantee has no check for
   nine milestones.
2. Behaviour. Run-time detection means "no `window.koda`" selects the mock. In a packaged desktop
   app, a preload that fails to load (a build path error, a window created without the preload)
   gives a fully working Koda on seed data: invented agents, conversations, costs and usage, with
   nothing on screen saying so. That is the exact case principle 6 and AGENTS.md rule 12 forbid, and
   the user may type a provider key into it.

The stated reason for waiting ("there is no PWA build yet") does not apply: `desktop` and `web` are
built by two different configs today (`electron.vite.config.ts` and `vite.web.config.ts`).

**Fix (L30; L28 unchanged):** move the build-time constant to M1 with two values and add the third
at M10.

- §5.1: "`__KODA_TARGET__` (Vite `define`) fixes the target from M1: `'desktop'` in the
  `electron-vite` renderer, `'web'` in `vite.web.config.ts`; `'pwa'` is added at M10." Rule 1: delete
  the "Until M10" sentence; keep the `if (__KODA_TARGET__ === 'web')` import and the sentinel check
  as the rule from M1. Add: "On the `desktop` target a missing `window.koda` is the 'no port within
  10 s' row of §4.1 (`reconnecting`, then main's crash screen); the mock is never a fallback."
- §5.12: remove "(M10)" from the `vite.shared.ts`, `electron.vite.config.ts`, `env.d.ts` and
  `vitest.config.ts` rows; the M10 change is only the `'pwa'` value.
- §10 #1: delete "(From M10.)" for the desktop bundle; the PWA half stays from M10. Add: "A desktop
  build loaded without the preload stays in `reconnecting` and issues no query to a mock."

### 3. [MAJOR] `settings.reset` has no per-key policy: it deletes `guardrails.*` rows and policy-`S` keys outside the rules `settings.set` enforces

**Where:** L26 §3 row `settings.reset` ("`{ keys?: string[] }` … → `{ reset: string[] }`", principal
"local-only for workspace keys; remote-allowed for the caller's device keys", errors "—"); §2.1 ("a
widening while the vault is not `unlocked` fails with `vault.locked`, also for `settings.set`"); §5.1
("`S` = written only by the named command, never by `settings.set`"); §7; no criterion in §10
mentions `settings.reset`. L03 §5.14 ("Every covered insert, update and delete increments [the
epoch]"; "A key in `row_versions` with no row is a **deleted** row"; item 3 "every deleted row …
caps every effective mode at `ask`").

**Problem:** every rule of the registry is written for `settings.set`. `settings.reset` deletes
rows and names no error, so as written:

- `settings.reset({ keys: ['guardrails.denylistExtra'] })` with the vault locked removes the user's
  extra protected paths. That is a widening while locked, which R74 forbids. If the implementation
  deletes the row as an ordinary settings write, the next load finds a key in `row_versions` with no
  row and treats it as tampering: `row_mac.invalid`, every mode capped at `ask`, review required. If
  it routes the delete through the covered write, nothing says it must be refused while locked.
- `settings.reset({ keys: ['guardrails.limits.identicalCalls'] })` changes a key that only
  `guardrails.setLimits` may write.
- `settings.reset({ keys: ['onboarding.completedAt'] })` puts a configured workspace back into first
  run (`firstRun` is "true while `onboarding.completedAt` is unset", §4.1).

**Fix (L26):** make reset the same operation as a set to the default. §3 row `settings.reset`,
behaviour: "each key is handled exactly as `settings.set(key, <registry default>)`: the same policy
(`S` keys → `settings.forbidden`), the same access per key, and for `guardrails.*` the same covered
write (a widening while not `unlocked` → `vault.locked`; a narrowing through the overlay). The call
is atomic: one refused key refuses the call." Errors: `settings.unknown_key`, `settings.forbidden`,
`vault.locked`. §10: add "`settings.reset` of `onboarding.completedAt` or of a
`guardrails.limits.*` key returns `settings.forbidden`; of a lengthened
`guardrails.denylistExtra` with the vault locked returns `vault.locked` and changes nothing; with
the vault unlocked it removes the row through a covered delete and the next boot reports no
`row_mac.invalid`."

### 4. [MINOR] Three documents name three different write paths for the `guardrails.*` settings

**Where:** L09 §2.5 ("written only through `guardrails.setLimits` and the two list commands of
§3.2"); L09 §3.2 (no list command exists; `guardrails.setLimits` takes "partial
`guardrails.limits.*` / `approvalExpiry.*`"); L26 §2.1 and §7 ("written only through L09's
commands"); L26 §5.1 (policy `L`, that is `settings.set`, for `guardrails.denylistExtra`,
`guardrails.sandboxReadExtra`, `guardrails.tasks.maxChainDepth`,
`guardrails.tasks.maxSystemStartsPerRootRun`, `guardrails.auditRetentionDays`); L26 §10 #24 ("a
widening `settings.set` of a `guardrails.*` key while the vault is locked fails with
`vault.locked`").

**Problem:** five keys have no L09 command at all, so "only through L09's commands" leaves them
unwritable, while the registry and criterion 24 write them with `settings.set`. A grep of the spec
finds no `guardrails.set…` command for either list.

**Fix:** keep the registry (it is the single source, R26). L09 §2.5: replace the clause by "written
through `guardrails.setLimits` (the `limits.*` and `approvalExpiry.*` keys, policy `S`) or through
`settings.set` (the other five, policy `L`); both paths make the covered write of L03 §5.14". L26
§2.1 Notes cell and §7: replace "written only through L09's commands" by "written through the path
its Policy column names, always as a covered write".

### 5. [MINOR] A device writing a local-only key gets `settings.forbidden` in one criterion and `rpc.forbidden` in two others

**Where:** L26 §10 #5 ("A `device:` principal calling `settings.set('launchAtLogin', true)` gets
`settings.forbidden`") against #20 ("`settings.set` of `hosts.maxOfflineHours` from a `device:`
principal gets `rpc.forbidden` (`local_only`)") and #23; §5.1 defines `settings.forbidden` only for
policy `S`; L30 §5.4 rule 5 maps `rpc.forbidden` on a device to "Do this on your computer".

**Fix (L26):** #5 first clause → `rpc.forbidden` (`local_only`). §3 row `settings.set`, Principal:
"remote-allowed, with `accessFor` by key (L01 §3.2): policy `L` keys are local-only". The second
clause of #5 (`runtimes.codex` from `local-desktop` → `settings.forbidden`) is right.

### 6. [MINOR] Legacy `launchAtLogin` can never reach the review card under the import's own rule, yet two criteria assert that it does

**Where:** L30 §5.10.1 "Only real choices" ("a field is applied only when it differs from the
UI-phase default … and from the target key's current value; otherwise `default`") against the next
bullet ("`launchAtLogin = true` … are `review`"), the mapping row ("`review` when `true`"), §10 #31
("`launchAtLogin: true` are returned as `review`") and L26 §10 #22. The UI-phase default is `true`
(`src/renderer/src/features/settings/lib/settings-store.ts` line 30; L26 §5.1 "Default changed from
the mock's `true`").

**Problem:** a stored `true` is the untouched default, so the first rule skips it as `default`; a
stored `false` equals the new default and is skipped too. Read the other way, every person who ever
opened a UI-phase build gets a card proposing an OS login item they never chose. The value never
had an effect in the UI phase (there was no main-side login item).

**Fix (L30, L26):** the first rule wins. §5.10.1: remove `launchAtLogin` from the `review` bullet
and make its mapping row "— (`default`: `true` was the UI-phase default and had no effect; `false`
is the current value)". L30 §10 #31 and L26 §10 #22: drop `launchAtLogin` from the `review` list and
assert `skipped` with reason `default`.

### 7. [MINOR] On the desktop import path, device-scope keys are written for the `system` principal and no window reads them

**Where:** L30 §5.10.1 ("runs the import below as the `system` principal with the same rules";
"Device-scope keys (D) are written for the calling principal"); L26 §2.2 (`device_settings.principal`
is "`local-desktop` or `device:<dev_id>`"); L30 §10 #32 expects `theme` applied.

**Problem:** `theme`, `density`, `locale`, `fontSize`, `sendWith`, `dateFormat`, `timeFormat`,
`landingPage` and the shortcut overrides are scope `D`. Written under `system` they are rows no
client reads (or a rejected insert), so the desktop path loses most of what the import exists for.

**Fix (L30 §5.10.1):** "Device-scope keys are written for `local-desktop` on both paths (the legacy
keys only ever belonged to this machine's window)." §10 #32: "`settings.all` called by
`local-desktop` returns `theme: 'light'` in `device`."

### 8. [MINOR] S2 describes a recovery that L06 no longer has

**Where:** L28 §5.5 S2 ("As S1 but kill the Core (`SIGKILL`) during the tool call; restart; run is
`interrupted`; the `execute` call is 'outcome unknown' and asks; approve → resumes; no duplicate
file write"); §10 #7. L06 §6.1 step 4 and step 7, §6.2 (resolution set `happened` / `skip` /
`run_again`).

**Problem:** S1's call is `write_file` (class `write`). L06 §6.1 step 4 fails such a call with
`run.interrupted` and a synthetic result; only the remote-effect and process sets become `unknown`.
So "as S1" yields no outcome-unknown question, and with `runs.autoResume = safe` the run may be
re-queued by itself. There is also no "approve" on an `outcome_unknown` approval, and `run_again`
executes the call a second time by design, which "no duplicate" would forbid.

**Fix (L28):** S2 → "As S1 with a `shell` call (class `execute`) in place of `write_file`; kill the
Core during the call; restart; the run is `interrupted`, the call is `unknown` and its
`outcome_unknown` approval asks 'Did this happen?'; `runs.resume` is refused with
`run.outcome_unknown`; answering `skip` leaves the command executed once (fixture counter) and the
run resumes. **S2a:** the same kill during `write_file`: the call is `failed` with `run.interrupted`,
no approval is raised, and with `runs.autoResume = safe` the run is re-queued once." §10 #7 keeps
its text and now matches.

### 9. [MINOR] S18 and its fixture test the forwarding-refused path with a setting that does not refuse the bridge, and assert "plan mode only" against R72

**Where:** L28 §5.5 S18 ("with `AllowTcpForwarding no` the runtime is offered in plan mode only");
§5.3 "Fake CLIs on hosts" ("a sshd configuration with `AllowTcpForwarding no`"). L05 §5.14.2 item 6
and L24b §5.31 item 9 ("refuses both remote forwards (`AllowTcpForwarding no` or `local`, and
`AllowStreamLocalForwarding no`)"; "`claude-cli` gets the mediation-`none` rules … (`plan`, and
`full-access` behind its acknowledgement); `codex` and ACP runtimes keep `ask` and `auto-edit`");
R72 ("never 'plan only'"); R73 (the bridge is a Unix socket reached by stream-local forwarding, TCP
is the fallback).

**Problem:** with only `AllowTcpForwarding no`, sshd still grants the stream-local forward, the
bridge works and mediation is unchanged, so the scenario's second half tests nothing. Its expected
result is the wording R72 replaced.

**Fix (L28):** fixture: "two sshd configurations: `AllowStreamLocalForwarding no` (the TCP fallback
of L24b §5.14 is used) and both `AllowTcpForwarding no` and `AllowStreamLocalForwarding no`
(forwarding refused)". S18 second half: "with both forwards refused the session shows
`runtime.bridge_forward_refused`; the fake `claude` is offered `plan`, and `full-access` behind the
R63 acknowledgement for that runtime and host; the fake `codex` keeps `ask` and `auto-edit`; no
runtime gets Koda tools (R72)".

### 10. [MINOR] B20 and B27 have no place in the perf run, and B20 paints "from cache" a cache L30 does not have

**Where:** L27 §5.2 B20 ("Remote PWA warm open over Tailscale … ≤ 1 s to inbox painted from cache; ≤
2 s to live data … PWA marks"), B27; §5.4 Benchmarks (the lists hold B1–B19, B21–B26, B28, B29, not
B20); §10 #1 ("writes a result for every budget id of §5.2 (except B26 … and B29 …); a missing id
fails the job"); §3 (`diagnostics.mark` is local-only). L24 §8 ("a warm open renders the inbox from
cache in ≤ 1 s and then syncs"). L30 §2 ("No SQLite tables … Query cache entry (in memory)"), §5.13
("The cache is in memory only"), §7 ("`localStorage` holds only presentation data").

**Problem:** (a) no harness measures B20, Tailscale cannot exist on a hosted runner, and a device
cannot call `diagnostics.mark`; (b) B27 is written by the weekly soak job, so criterion 1 fails
every ordinary run for B20 and B27; (c) a reopened PWA has an empty query cache, so there is no
inbox to paint before the socket is up. Meeting B20 as written would need a persistent data cache on
the phone, which no document designs and R85 rules out.

**Fix (L27, L24):** B20 → "Remote PWA warm open, PWA mobile layer (L28 §5.1) against a headless Core
on loopback: shell painted from the service-worker precache ≤ 1 s; inbox painted with live data ≤
2 s; timing; marks recorded in the page and read by the Playwright harness". §5.4 Benchmarks: add
"B20 in the PWA mobile job". §10 #1: "(except B20, written by the PWA mobile job; B26, by the `ssh`
job; B27, by the weekly soak job; B29, by release runs)". L24 §8: "a warm open renders the shell
from the precache in ≤ 1 s and the inbox once connected (L27 B20)".

### 11. [MINOR] The real-Core web suite is said to run against a build that cannot attach, and no layer says how a test client becomes `local-desktop`

**Where:** L28 §5.1 "Web e2e (real Core)" ("against the web build attached to a headless real Core
over `ws` (`--dev-attach`)") and "Headless end-to-end" ("driving a headless `koda-core` process over
the WebSocket transport"); §5.4 ("a real Core in a temp dir over the IPC/WS transport"). L30 §5.1
rule 2 ("The plugin is not registered in `build:web`, so `?core=attach` on a static build shows 'Dev
Core not available'"); L30 §5.12 `e2e/fixtures.ts` ("`transport: 'mock'` (only value today …)"); L01
§5.13 (dev attach needs a development data dir or `--i-know`, an `Origin` equal to `--dev-origin`,
the token from `dev-attach.token`, and allows one connection at a time).

**Problem:** the `@core-flow` suite cannot attach from a static `build:web`. The Vitest layers need
a `local-desktop` client over WebSocket and the only such path is dev attach, whose conditions (the
`.koda-dev` marker in the temp dir, the `Origin` header, one connection) are not stated for the
harness. Playwright's default parallel workers would have every second page refused.

**Fix (L28 §5.1, L30 §5.12):** "Web e2e (real Core)" → "against the Vite dev server (`dev:web`) with
`?core=attach`; one headless Core and one data dir per Playwright worker, each on its own port and
`--dev-origin`". "Headless end-to-end" and §5.4 (b) → "the test client connects by dev attach: the
temp data dir holds the `.koda-dev` marker, the client reads `dev-attach.token` and sends the
`Origin` given with `--dev-origin`; one client per Core; a second principal in a scenario (S10)
is a paired device". L30 §5.12 `e2e/fixtures.ts`: "option `transport: 'mock' | 'attach'`".

### 12. [MINOR] No shared fake answers the provider HTTP calls that onboarding and L04 criteria need, and no fixture proves "no network"

**Where:** L28 §5.2 (`FakeLanguageModel`, brand `fake`, at the AI SDK interface) and §5.3 (no
provider HTTP fixture); L04 §5.5 (`api-key` and `custom` tests are `GET /models` over HTTP; `local`
is Ollama `GET /api/version`) and L04 §10 #2, #10, #17 ("a fake HTTP server", "a fake Ollama");
L26 §10 #10 ("Onboarding with a fake provider returning 401 … with a timeout") and #19 ("no request
reaches the model download host (network spy)"); L28 §5.6 ("first run onboarding with a fake
provider"); L27 §5.4 ("no network except the OpenSSH fixture").

**Problem:** the fake model cannot answer a `GET /models` probe, and onboarding offers no `fake`
brand, so L26 #10 and the Electron onboarding scenario have nothing to point the Anthropic or
OpenAI card at. "Network spy" is named once and defined nowhere.

**Fix (L28 §5.3):** add two rows. "Fake provider HTTP — a loopback server with the model-list
shapes of each catalogue brand, OpenAI-compatible `/models`, Ollama `/api/version` and the
models.dev snapshot; scripted 200, 401, 429 with `retry-after`, and no answer; test builds read
brand base URLs from `KODA_TEST_PROVIDER_BASE` — used by L04, L26". "Egress guard — the test
process fails any connection to a non-loopback address and records it; on in every layer except
real smoke — used by L11, L26 #19, L27, L29". L26 #10 and #19 name these fixtures.

### 13. [MINOR] The mock Core never implements `vault.*`, but onboarding step 2 reads `vault.status` before it shows a key field

**Where:** L30 §5.2 ("Procedures that have no meaning in a browser (`storage.export`, `vault.*`, …)
are never implemented"; every other procedure "answers as `unavailable`"); L26 §4.1 ("before showing
any key field the step reads L03 `vault.status`") and §5.9 step 2; L30 §5.2 `seed=empty`
("onboarding and empty-state screenshots").

**Problem:** on the web target `vault.status` is `unavailable`, a state the vault branch of L26 §4.1
does not have, so the onboarding screenshots and the web e2e of the Connect step show neither key
fields nor the passphrase card.

**Fix (L30 §5.2):** "… (`storage.export`, `vault.setup` and the other vault commands, …) are never
implemented; `vault.status` is implemented and always answers `unlocked`."

### 14. [MINOR] L28 criteria 8 and 9 are untagged but cover scenarios that cannot run on `linux-ci`; I4 and I6 are wider than what can hold

**Where:** L28 §10 "Criteria without a tag run on `linux-ci`", #8 ("I1 holds for every scenario
S1–S19"), #9, #14; §5.5 S16 (`ssh-windows`, a windows-2025 runner); §5.9 (the SSH container tests
are in "Branch health", not in the push gate that lists "headless e2e (3 OSes)"); §5.7 I4 ("every
committed write produced a change-feed record") and I6 ("replaying every command with the same
`idempotencyKey` …").

**Problem:** by L28's own rule #8 and #9 must pass on the Ubuntu runner, where S16 cannot run.
I4 as written fails on every ledger row, audit row, block snapshot and `idempotency_keys` row,
which by design have no feed record. I6 covers commands whose metadata says `idempotent: false`
(L01 §3.2), for which L01 promises nothing.

**Fix (L28):** §5.5: add a column "Runs in" (S1–S10, S13–S15: headless e2e on the three OSes;
S11, S12, S17–S19: `ssh` container job; S16: `ssh-windows`). #8, #9, #14: "for every scenario in
the job that runs it; S16 `[windows-ci]`". I4: "every command result's `changeSeq` and every system
write to a table whose owner lists a topic (L00 §4.6) has a feed record with that topic". I6:
"every command whose metadata is `idempotent: true`".

### 15. [MINOR] L26 states guarantees that no criterion tests

**Where:** L26 §7 ("Avatar uploads are re-encoded to PNG by the Core (strips metadata, rejects
non-images)"); §3 `app.about` ("only `version`, `contractVersion` to devices"); §5.8 (the folder
must not be inside `userData`, the data dir, a system directory or another agent's output folder;
"Move existing agent folders" in one transaction per agent); §5.7 ("if the user removed the login
item in the OS, the setting is updated to `false`"); §10.

**Fix (L26 §10):** add four criteria. "`profile.setAvatar` with a JPEG carrying EXIF stores a PNG
with no metadata; a non-image upload returns `profile.avatar_invalid`." "`app.about` called by a
`device:` principal returns only `version` and `contractVersion`." "`settings.set('workspaceFolder')`
to the data dir, to `/` and to another agent's output folder returns `settings.invalid_value`; a
move interrupted after the first agent leaves that agent on the new path and the others on the old
one, each with matching L10 rows." "With the fake main reporting the login item absent at boot,
`launchAtLogin` reads `false`."

### 16. [MINOR] Names that differ between documents

**Where and fix, each one line:**

- L30 §5.9 row 19: "`budgetUsd` → `budgets.set`". No such procedure exists; L21 §9 and L09 §3.2 name
  `guardrails.setBudget`. Replace.
- L30 §5.3 table, row `onboarding.starterTeam`: owner "L26". L10 §3 owns it. Replace by L10.
- L30 §3 ("Renderer-originated codes: `core.unavailable`, `rpc.cancelled`. No new codes") against
  §5.4 rule 6 (`runCommand` rejects `rpc.rate_limited` locally). Add it to the §3 list.
- L26 §3 `onboarding.status` is local-only, while L01 §3.3 `system.boot` (remote-allowed) returns it
  and L30 §5.8 seeds it on every target. L26: make `onboarding.status` remote-allowed (read only).
- L27 §5.1 names the runner class `ci-linux`; L27 §10, L28 §1 and L29 §10 name the environment tag
  `linux-ci`; L28 §5.1 uses `ci-linux` for a time target. L27 §5.1: add "the `ci-linux` runner class
  is the machine of the `linux-ci` tag (L28 §1)".
- L28 §5.5 S17: "the lease stops the host after `autonomy_max_offline_days` (R78)". R83 moved the
  lease to the host row. Replace "(R78)" by "(R83, L24b §2.1)".
