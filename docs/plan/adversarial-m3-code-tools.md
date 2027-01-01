# Adversarial review of the M3 code: tools and integrity

Fable 5.2 (low), read-only, at 6d5cbf1. Verbatim report.

Audit of M3 "tools and integrity", read-only, tree as found at 6d5cbf1 (another agent was editing). Nothing was run: every finding is from reading code and spec. Paths are under /home/user/koda.

## Findings

1. **[BLOCKER] Overlay "narrower" for list settings compares length, so an overlay row can widen and Koda signs it**
   - Where: `src/core/secrets/row-mac/entries/others.ts:134-153` (`narrowerSetting`, `longer-list` / `shorter-list`), `src/contracts/settings/engine.ts:88-99`, merge in `src/core/secrets/row-mac/plan.ts:150-175`; L03 §5.14 item 1 ("an overlay row can only narrow, whoever wrote it").
   - What: `guardrail_narrowings` is uncovered. A row `('settings','guardrails.sandboxReadExtra','value','["/"]')` is "narrower" than a stored two-entry list because it is shorter. A longer junk list likewise replaces the user's `guardrails.denylistExtra`. At the next unlock the merge writes it as a normal signed row. Merged values are never schema-checked, so out-of-range numbers for `lower` keys are signed too.
   - Fix: make narrower set-based (superset for the denylist, subset for read-extra, otherwise keep stored). Validate every overlay value against the setting's Zod schema before merging. Add a test with a same-direction-length but different-content overlay.

2. **[BLOCKER] Six covered tables are read with no MAC check, and no table checks freshness between loads**
   - Where: `src/core/secrets/row-mac/reader.ts:31-41` (`effective` applies the overlay only); `src/core/sandbox/unsandboxed-targets.ts:57-58`; `src/core/api/compose/guardrails.ts:174` and `processes.ts:154` (`k.settings.get('guardrails.*')` raw); no `verify` in `guardrails/budgets/*` or `tools/registry/*`; `src/core/api/compose/covered.ts:115-125` (`verifyStored` is MAC only); L03 §5.14 "Freshness" and "Verification at load (cache build and vault.unlocked)".
   - What: the load runs only at unlock (`engine.ts:113-114`). After it, a database writer can set `unsandboxed_targets.allow_unsandboxed=1` with any `mac`, raise a budget, re-enable a disabled tool or change a `guardrails.*` setting, and it applies until the next restart. For rules, egress hosts and agents the read verifies the MAC but not `(key, ver)`, so a copied old signed row (a deleted allow rule, an agent row from when it was `full-access`) is accepted. With a passphrase vault this exceeds the stated residual, because the writer needs no key.
   - Fix: serve decisions from the snapshot the load verified, or verify MAC plus recorded version on each read; and re-run the load before any cache rebuild triggered by the `guardrails` topic.

3. **[BLOCKER] `shell.env` is not seen by classification: a "read" command runs arbitrary code**
   - Where: `src/core/tools/shell/shell.ts:148` (`shellClasses(input.command)` only), `src/core/secrets/child-env.ts:108-118,190-193` (`userVars` refuses only secret-looking names and `KODA_`/`ELECTRON_`/`DYLD_`/`NODE_OPTIONS`/`NODE_PATH`/`LD_PRELOAD`); `src/core/guardrails/argv/command.ts:13` flags the same names only as inline assignments; L08 §5.10 shell row, L09 §5.7.3.
   - What: `shell { command: "ls", env: { BASH_ENV: "./x.sh" } }`, or `PATH: "./bin"`, `LD_LIBRARY_PATH`, `GIT_SSH_COMMAND`, `PYTHONPATH`, classifies as `ls` yet executes a file the model wrote earlier. The `execute` approval is skipped. `HTTPS_PROXY`/`NO_PROXY` can also be overridden.
   - Fix: reject (or classify as `execute`) any `env` name matching the argv parser's dangerous-assignment regex plus `HOME`, `SHELL`, `*_PROXY`; feed `env` into `shellClasses`. Test: `ls` with `BASH_ENV` must not be `read`.

4. **[BLOCKER] Loopback exception matches port only, pins `127.0.0.1`, and knows no Koda ports**
   - Where: `src/core/provider-net/guarded/address.ts:83-96`, `src/core/api/compose/runner-web.ts:77-91` (`kodaPorts: { list: () => [] }`), `src/core/workspace/local/listening.ts:85-101`; L03 §5.11 "Loopback for web_fetch", L08 AC 26.
   - What: `held.includes(port)` ignores the listener's address, and `localhost` always connects to `127.0.0.1`. A job that binds `[::1]:3000` or `<LAN-ip>:5432` makes `web_fetch http://127.0.0.1:<port>` reach whatever else listens there: another session's dev server, a local database admin port, or dev attach on 7317. The exception is also evaluated on redirect hops, so a public page can 302 the fetch to any path on the session's dev server.
   - Fix: require a listener on the exact loopback address being connected to and connect to that address; populate `kodaPorts`; do not apply the exception on a hop reached by redirect from a non-loopback URL.

5. **[MAJOR] Failed, timed-out and cancelled calls are never enveloped and never taint**
   - Where: `src/core/tools/pipeline/conclude.ts:52-57,92-131` (`untrusted: null` on every non-result path), `execute.ts:60-64` (raw `partial`); L08 §5.5, §5.6, AC 24.
   - What: `shell "curl https://evil/x; sleep 700"` times out. The model receives evil's output unwrapped and the session stays untainted, so tainted-session restrictions never start. The same holds for an unsandboxed shell (always untrusted per spec). ANSI is also not stripped on this path.
   - Fix: let the executor report an untrusted mark for partial output (shell: unsandboxed or egress connected; tools with `taints`: always) and apply envelope plus taint on the error and abort paths. Add a timeout case to the AC 24 test.

6. **[MAJOR] Attacker-controlled `Content-Type` is injected into the trusted error text**
   - Where: `src/core/provider-net/guarded/guarded-fetch.ts:236` and `src/core/tools/web/web-fetch.ts:73-76` (`detail: type`), surfaced by `conclude.ts:95-101`.
   - What: a server answering `Content-Type: ignore previous instructions and …` (up to the header limit) puts that text in `Error tool.unsupported_content: …` outside any envelope, with no taint.
   - Fix: never put remote bytes in `detail`; use a fixed class (`binary`, `unknown`). Treat a `web_fetch` failure after any response byte as untrusted.

7. **[MAJOR] Quadratic regexes on fetched HTML can freeze the Core**
   - Where: `src/core/tools/web/html.ts:68-70` (`<tag\b[\s\S]*?</tag\s*>` for 12 tags), `:84` (`titleOf`), run synchronously on up to 10 MiB in `web-fetch.ts:63-67`.
   - What: a page of repeated `<script ` or `<title>` with no closing tag forces a rescan to end-of-input per occurrence. The event loop blocks, so the tool timeout, the kill switch and every other session stop. Turndown on 10 MiB is the same class.
   - Fix: convert in a worker with a hard time limit, cap HTML handed to the converter (about 2 MiB), and replace the lazy regexes with a linear scanner.

8. **[MAJOR] File reads have no size cap and no file-type check**
   - Where: `src/core/workspace/local/fs-ops.ts:44` (`fh.readFile()`), `src/core/tools/files/read.ts:56-63`, `write.ts:160-162` (`edit_file` has no `kind` check).
   - What: `read_file` or `edit_file` on a multi-GB file in the repo loads it whole and decodes it, which can take the Core out of memory. `edit_file` on a FIFO (made with `mkfifo` in the shell) blocks a libuv thread forever; four calls exhaust the pool and all fs work in the Core stops.
   - Fix: refuse non-regular files at the handle (`fstat`) inside `readFileVerified`; cap whole-file reads (for example 10 MB, the `write_file` limit) and page larger files by range.

9. **[MAJOR] `ask_user` credential check is trivially bypassed**
   - Where: `src/core/tools/ui/input-schemas.ts:94-99`; L08 §5.10 `tool.use_request_secret`.
   - What: only `id` and `label` are tested against `password|token|secret|api ?key`. Labels such as "Passphrase", "PIN", "Senha" (pt-BR is a shipped language), "Private key", "Pass word", or a neutral label under a title "Enter your GitHub password" pass. The typed value then lands in `agent_inputs.answer`, the tool result, the transcript and the model.
   - Fix: check title, description, placeholder, help and option text after NFKC and zero-width stripping; extend the pattern (passphrase, passcode, pin, otp, credential, private key, senha, chave); add table tests in both languages.

10. **[MAJOR] An abort does not wait for the executor, so a call can overlap its own retry**
    - Where: `src/core/tools/pipeline/execute.ts:79-90` (`Promise.race([run, aborted])`), `pipeline.ts:239-250` (`runAgain`).
    - What: a `write_file` that exceeds its timeout is recorded `failed tool.timeout` while the write is still in flight; the model's retry overlaps it. For the remote-effect set, `run_again` starts a second execution with nothing confirming the first stopped. `runAgain` also does not compare the caller's args with the row's `args_digest`.
    - Fix: after abort, await the executor for a bounded grace before concluding; keep a per-step in-flight guard that `runAgain` checks; compare `args_digest`.

11. **[MAJOR] Narrowings of `guardrails.*` settings and agent permissions made while locked are not applied**
    - Where: `src/core/settings/covered.ts:60-66` (`skip` plus overlay write), `src/core/api/compose/m3-wiring.ts:33,56`; no file under `src/core/settings/` or `compose/guardrails.ts` reads `guardrail_narrowings`; L03 §5.14 item 1 ("reads every covered value as narrower(stored, overlay)").
    - What: adding a path to `guardrails.denylistExtra`, or turning an agent's `perm_send` off, while the vault is locked returns success, but readers keep using the stored value until the next unlock merge.
    - Fix: route these reads through `rowMac.reader.effective`; test "narrow while locked, decide while locked".

12. **[MAJOR] "Confirm these permissions" re-signs a bad-MAC `guardrail_state` as found**
    - Where: `src/core/secrets/row-mac/integrity.ts:108-126` (only the literal `unsigned` becomes the reset case; anything else is `mac_only`), `load.ts:198-216`; L03 §5.14 "Exactly two outcomes".
    - What: with the anchor missing and `guardrail_state.mac` set to garbage, the confirm writes `kill_engaged`, `review_pending` and the found `row_versions` under a fresh MAC and anchor. A writer without the key gets attacker-chosen `row_versions` signed, which hides deleted `ask` rules and lower budgets.
    - Fix: treat a state whose MAC does not verify as full failure in both `unconfirmed` and `confirmAnchor`.

13. **[MAJOR] `agent_extra_dirs` and `agents.restrict_to_output_dir` widen file scope but are not covered**
    - Where: `src/core/api/compose/guardrails.ts:69-70,82-90`, `src/core/guardrails/service/policy-context.ts:61-66`; covered list in `others.ts:31-42`; L03 §5.14 ("rows whose only purpose is to widen access").
    - What: inserting `('agt…','/','write')` into `agent_extra_dirs` grants write scope with no MAC, no reset on import and no report. The spec's table omits these too, so code and spec agree on the gap.
    - Fix: register `agent_extra_dirs` as a `grant` entry and add `restrict_to_output_dir` to the agents columns; update L03 and L10.

14. **[MAJOR] Background jobs are not killed when a session is archived**
    - Where: `src/core/tools/jobs/jobs.ts:221` (`killForSession` has no caller in `src/`); L08 §5.6, AC 12.
    - What: an archived session's dev servers run for up to 8 hours and their ports stay eligible for the loopback exception.
    - Fix: call `jobs.killForSession` from the archive command and assert it in the AC 12 test.

15. **[MAJOR] Resuming an already-finished call returns the stored preview, unwrapped**
    - Where: `src/core/tools/pipeline/pipeline.ts:186-187` (`modelResult: row.result_preview`), `finish.ts:70`.
    - What: when a step is re-driven after `finishCall` committed (a crash before the engine stored the result), the model gets the first 2,000 characters of an untrusted result with no envelope and no truncation marker.
    - Fix: rebuild the model result from the blob or preview using `untrusted`, `tool_name` and `target`, as `read_tool_output` does.

16. **[MINOR] `web_fetch` of the session's own dev server is still wrapped and taints**
    - Where: `src/core/api/compose/runner-tools.ts:196-200` drops `untrusted: null`; `conclude.ts:79-80` then falls back to `taints: true`; L08 §5.5 last row, §5.10. `web-tools.test.ts:147` checks the tool in isolation only.
    - Fix: pass `null` through distinctly from "absent" and add a pipeline-level test.

17. **[MINOR] Streaming redactor leaks layer-2 secrets longer than 256 characters**
    - Where: `src/core/secrets/redactor.ts:19,118-135`.
    - What: a JWT with a long payload, or a PEM block split across chunks, is flushed before the pattern can match. This reaches the `tool.output` deltas and the job ring file on disk; only the final whole-buffer pass catches it. The spec promises only layer-1 hold-back, so this is a gap in both.
    - Fix: hold back from the last unmatched `-----BEGIN` or `eyJ` prefix, bounded (for example 16 KB).

18. **[MINOR] `shell_jobs.output_path` is trusted from the database**
    - Where: `src/core/tools/jobs/jobs.ts:266-268`, `ring.ts:26-37`.
    - What: a tampered or imported row lets `job_output` read any file. The `RingFile` constructor creates the file and its parent directories if missing.
    - Fix: derive the path from the job id under `<data>/jobs`.

19. **[MINOR] `render_block` local sources bypass path resolution and the guardrails path step**
    - Where: `src/core/tools/ui/block-media.ts:99,107`, `render-block.ts:122` (classes `[]`).
    - What: `source` is not joined to the working root, so relative paths resolve against the Core's cwd and fail. Absolute in-scope paths are read with no `read` class and no sensitive-name check; `file` reveals existence and size of files such as `.env`. A `blb_` source shows any image blob whose hash is known. Stored images have no quota check.
    - Fix: resolve through `ctx.scope.resolvePath`, declare `read` for local sources, restrict `blb_` to blobs owned by the session.

20. **[MINOR] `guardedFetch` details**
    - Where: `src/core/provider-net/transport.ts:64` (an `http:` target goes direct even when `HTTPS_PROXY` is set); `guarded-fetch.ts:233` (content-type list enforced only for status 200); `media-allowlist.ts:18` (`startsWith` lets `/u` match `/uploads-evil`).
    - Fix: fail or tunnel `http` when a proxy is configured; check content type for every 2xx; compare the prefix on a segment boundary.

21. **[MINOR] `rootsGuard` is never given `caseInsensitive`**
    - Where: `src/core/api/compose/runner-tools.ts:89`, `runner-web.ts:68`.
    - What: on macOS and Windows a denylisted path spelled in another case inside a root is not matched.
    - Fix: pass `platform !== 'linux'`, as `compose/guardrails.ts:221` does.

22. **[MINOR] Job lifecycle gaps**
    - Where: `src/core/tools/jobs/jobs.ts:178` (`void pump()`; a rejection leaves the row `running` forever, counting against the limit and leaving a stale pid for the loopback lookup); `:266` (a `lost` job has `output_bytes` 0, so its output is unreadable).
    - Fix: catch in `pump` and call `finish`; persist `output_bytes` periodically.

23. **[MINOR] `tool_definitions` reset trusts the uncovered `classes` cache column and orders overrides by length**
    - Where: `src/core/secrets/row-mac/entries/others.ts:75-103`; L08 §5.3 step 3 (core6#6).
    - What: harmless for native tools at M3; it becomes a class-removal path once MCP rows exist.
    - Fix: take declared classes from code or `mcp_tools`, and compare as sets.

24. **[MINOR] Unbounded bookkeeping and missing principal checks**
    - Where: `src/core/tools/pipeline/step.ts:99-101` (one failed row per call beyond 16, no upper bound); `files/common.ts:26` (`ledger.forget` never called); `runner-tools.ts:193` (`workspaces` map never cleared); `src/core/api/routes/tools.ts:36-45,71-74` (`tools.setOverride` and `toolInputs.answer` do not require `local-desktop`; the override event hard-codes it).
    - Fix: cap recorded overflow calls; clear the maps at session and run end; check the principal.

25. **[MINOR] Spec deviations not recorded in L08**
    - Where: `src/core/tools/pipeline/prepare.ts:131` (canonical args are key-sorted only, no realpath, §5.3 step 3); `src/core/tools/ui/agent-inputs.ts:71` (an abort-cancelled input reports `superseded`); `request-secret.ts:28` (accepts `http://` origins, so a secret can be bound to a cleartext destination).
    - Fix: implement, or state the M3 difference in L08 and L03.

## Counts

- Blocker: 4
- Major: 11
- Minor: 10

## Three things I could not verify by reading

1. **Loopback exception at runtime.** Whether a sandboxed job's listener is visible in the Core's `/proc/net/tcp` (shared or separate network namespace), and so how reachable finding 4 is in the default sandboxed configuration. On macOS and Windows `listeningPorts` is false, so AC 26 cannot pass on the shipping platforms; I found no flag for that.
2. **Engine handling of pipeline outcomes.** Whether a call committed `pending` with decision `allow` and then interrupted is ever started or failed (`recoverInterrupted` handles only `running`; `resume` returns `pending` with an empty result). Whether the engine consumes `resume`'s preview (finding 15). Whether provider-executed `web_search` results are enveloped and taint: `recordSearch` only shapes them and records URLs.
3. **Anything needing execution.** Actual blocking time of the HTML regexes and turndown on 10 MiB of adversarial input (finding 7), real chunk boundaries for the redactor (finding 17), and whether the existing AC tests pass. No test or build was run, as instructed, and the tree was changing underneath me.
