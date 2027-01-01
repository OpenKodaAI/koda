# Verification of review 06 — settings-tests-renderer

Summary: 16 findings — 15 closed, 1 partly, 0 open (blockers/majors not closed: none)

Verified against the current text of L26, L27, L28, L30 and the sections of L01, L04, L09, L24 and
L24b that the fixes touch or restate.

| #   | Severity | Title (short)                                                         | Status | Where fixed (doc §)                                                                                                                                                                                                                              | What remains (if not closed)                                                                                            |
| --- | -------- | --------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| 1   | MAJOR    | Sent command reported failed after 5 s                                | closed | L30 §4.2 (`unconfirmed` state, four rows; the 5 s row limited to "never sent"), §4.1 PWA paragraph, §5.4 rule 1, §5.5 step 3, §6 "Command fails", §10 #10, #35, #36; consistent with L01 §5.4                                                    | —                                                                                                                       |
| 2   | MAJOR    | Mock Core excluded only from M10; desktop without preload runs mock   | closed | L30 §5.1 (`__KODA_TARGET__` from M1, "never detected at run time", rule 1 "the mock is never a fallback"), §5.12 (`vite.shared.ts`, `electron.vite.config.ts`, `env.d.ts`, `vitest.config.ts` rows), §10 #1; L28 §5.4 bundle check agrees        | —                                                                                                                       |
| 3   | MAJOR    | `settings.reset` has no per-key policy                                | closed | L26 §3 row `settings.reset` (same as `settings.set(key, default)`, atomic, errors `settings.unknown_key`, `settings.forbidden`, `vault.locked`, `rpc.forbidden`), §10 #25                                                                        | —                                                                                                                       |
| 4   | MINOR    | Three write paths named for `guardrails.*`                            | closed | L09 §2.5 (two paths, both covered writes); L26 §2.1 `mac` cell and §7 ("the path its Policy column names")                                                                                                                                       | —                                                                                                                       |
| 5   | MINOR    | `settings.forbidden` vs `rpc.forbidden` for a device                  | closed | L26 §3 row `settings.set` (Principal), §10 #5                                                                                                                                                                                                    | —                                                                                                                       |
| 6   | MINOR    | Legacy `launchAtLogin` can never reach the review card                | closed | L30 §5.10.1 (review bullet and mapping row "— (`default` …)"), §10 #31; L26 §10 #22                                                                                                                                                              | —                                                                                                                       |
| 7   | MINOR    | Desktop import writes device keys for `system`                        | closed | L30 §5.10.1 "Idempotent" bullet (device keys written for `local-desktop` on both paths), §10 #32                                                                                                                                                 | —                                                                                                                       |
| 8   | MINOR    | S2 describes a recovery L06 no longer has                             | closed | L28 §5.5 S2 (`shell`, `outcome_unknown`, `skip`), S2a, §10 #7, #18                                                                                                                                                                               | —                                                                                                                       |
| 9   | MINOR    | S18 tests forwarding-refused with the wrong sshd setting, "plan only" | closed | L28 §5.3 "Fake CLIs on hosts" (two sshd configurations), §5.5 S18, §10 #20; matches L24b §5.31 items 4 and 9                                                                                                                                     | —                                                                                                                       |
| 10  | MINOR    | B20 and B27 have no place in the perf run; B20 "from cache"           | closed | L27 §5.2 B20, §5.4 Benchmarks, §10 #1 (B20, B26, B27, B29 excepted); L24 §8 (line 702–703); L28 §5.1                                                                                                                                             | —                                                                                                                       |
| 11  | MINOR    | Real-Core web suite cannot attach; no path to `local-desktop`         | partly | L28 §5.1 (layer rows, "How a test client becomes `local-desktop`"), §5.4 (b), §10 #21; L30 §5.12 `e2e/fixtures.ts`                                                                                                                               | L30 §5.1 rules 2 and 4 still fix the attach address at one port (7317), against L28's "each on its own port"; see below |
| 12  | MINOR    | No fake for provider HTTP; "network spy" undefined                    | closed | L28 §5.3 rows "Fake provider HTTP" and "Egress guard", §10 #19; L26 §10 #10, #19; L04 §10 preamble                                                                                                                                               | —                                                                                                                       |
| 13  | MINOR    | Mock never implements `vault.*` but onboarding reads `vault.status`   | closed | L30 §5.2 (`vault.status` implemented, always `unlocked`)                                                                                                                                                                                         | —                                                                                                                       |
| 14  | MINOR    | L28 #8/#9 untagged; I4 and I6 too wide                                | closed | L28 §1 (environment tags, job names), §5.5 "Runs in" column, §5.7 I4 and I6, §10 #8, #9, #14                                                                                                                                                     | —                                                                                                                       |
| 15  | MINOR    | L26 guarantees with no criterion                                      | closed | L26 §10 #26–#29; §3 `profile.setAvatar` error `profile.avatar_invalid`                                                                                                                                                                           | —                                                                                                                       |
| 16  | MINOR    | Names that differ between documents (six items)                       | closed | L30 §5.9 row 19 (`guardrails.setBudget`), §5.3 (`onboarding.starterTeam` owner L10), §3 (`rpc.rate_limited` listed, §10 #37); L26 §3 `onboarding.status` remote-allowed, §10 #27; L27 §5.1 (`ci-linux` = `linux-ci`); L28 S17 "(R83, L24b §2.1)" | —                                                                                                                       |

## Not closed

### 11. [MINOR] Real-Core web suite: per-worker Cores against a single fixed attach address — partly

The L28 half is fixed: §5.1 "Web e2e (real Core)" now runs "against the Vite dev server (`dev:web`)
with `?core=attach`; one headless Core and one data dir per Playwright worker, each on its own port
and `--dev-origin`", the paragraph "How a test client becomes `local-desktop`" states the marker,
token and `Origin`, and §10 #21 tests two parallel workers. L30 §5.12 names the fixture option
`transport: 'mock' | 'attach'`.

What remains is a restatement in L30 that contradicts "each on its own port". L30 §5.1 rule 2 says
the web target fetches `/__koda/attach` and the plugin "answers with
`{ url: 'ws://127.0.0.1:7317/rpc', token }`, the token read from `<dataDir>/dev-attach.token`", and
rule 4 says "the Vite dev server adds `ws://127.0.0.1:7317` only when `?core=attach` support is
registered" (CSP `connect-src`). As written the plugin hands every page the same URL and one token,
so two workers reach the same Core, which "accepts one dev-attach connection at a time" (rule 2):
the second worker is refused, which is the defect the finding described and L28 #21 forbids. A
worker's Core on another port is also outside the dev server's `connect-src`. L28 also says "the
Vite dev server" in the singular while giving each worker its own `--dev-origin`, which needs one
dev server per worker.

Smallest change that closes it:

- L30 §5.1 rule 2: "… answers with `{ url, token }`: `url` is `ws://127.0.0.1:<port>/rpc` for the
  Core the dev server was started for (`KODA_ATTACH_PORT`, default 7317) and the token is read from
  that Core's `<dataDir>/dev-attach.token` (`KODA_DATA_DIR`)". Rule 4: replace
  `ws://127.0.0.1:7317` by "that address".
- L28 §5.1 "Web e2e (real Core)": "one Vite dev server, one headless Core and one data dir per
  Playwright worker, each pair on its own ports, the Core started with that dev server's origin as
  `--dev-origin`".

(The variable names are a suggestion; any stated way for the plugin to learn the port and data dir
closes the item. They would be test/dev-only inputs, to be listed with L30 §11's coordinator items.)
