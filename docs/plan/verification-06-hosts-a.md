# Verification of review 06 — hosts-a

Summary: 17 findings — 15 closed, 2 partly, 0 open (blockers/majors not closed: #5, #8)

Report verified: `docs/plan/adversarial-review-06-hosts-a.md` (0 blockers, 8 majors, 9 minors).
Read for this check: L24b §2.1, §2.4, §2.6, §3.1–§3.2 (the rows the findings name), §4.1–§4.7,
§5.1–§5.15, §5.23, §5.32 (first bullet), §6, §7, §8, §10 (criteria 1–26 as named, 47, 61, 66, 79,
92–109), §11; L09 §5.9 "Koda" row, §5.10 agentless row, AC 81; L02 §5.10 `import.sanitize` and
criterion 31; L20 §5.x "PTY host process" bullets; L08 §5.7 streaming row. Nothing was executed.

| #   | Severity | Title (short)                                                   | Status | Where fixed (doc §)                                                                                                                                                             | What remains (if not closed)                                                                                                                                         |
| --- | -------- | --------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | MAJOR    | Detached mirror leaves host run alive and non-terminal          | closed | L24b §4.5 "Detach settles the mirror's runs", §4.6 column "mirror becomes `detached`" and rule 3, §4.7 last column, §5.10 refresh bullet, §2.4 `pending_control`, §6, §7, AC 93 | —                                                                                                                                                                    |
| 2   | MAJOR    | Reconnect within 45 s gets `host.link_busy`; `busy` is stuck    | closed | L24b §5.14 steps 3 and 6, §4.4 column "backoff timer (§5.11), SSH still `online`" and the paragraph under the table, §6 row, AC 94                                              | —                                                                                                                                                                    |
| 3   | MAJOR    | Worker `home.*` authorised by the caller's root grants          | closed | L24b §2.4 `root_run_id` / `grants_run_id` / `home_grants`, §3.2 check paragraph, §4.6 rule 5, §5.15 `home` row, §5.19 first bullets, §5.32 `on: 'host'`, §7 (two rows), AC 92   | — (note below: a gloss in §3.2 is shorter than §2.4, not a contradiction)                                                                                            |
| 4   | MAJOR    | Ten channels shared, unbounded queue                            | closed | L24b §5.1 "Connections and channels", §3.4 `host.busy`, §8, AC 95                                                                                                               | —                                                                                                                                                                    |
| 5   | MAJOR    | PTY spawn cannot run under the frame supervisor                 | partly | L24b §5.5 table row "`spawn` with PTY options", §5.6 "Streaming mode" intro and "PTY variant", §2.6 `run/<prc_id>.hb` row, §5.30 PTY row, §5.2 (`-tt`), L08 §5.7 row, AC 79     | L20 still says "On hosts, PTYs are an `ssh2` shell channel with a pty", against L24b §5.5 "never a shell channel"                                                    |
| 6   | MAJOR    | System OpenSSH transport runs with the user's session options   | closed | L24b §5.2 "Fixed options (hosts-a #6)", §7 rows "Remote shell injection…" and "Forwarded SSH agent…", AC 61                                                                     | — (note below on `ClearAllForwardings` and `-O forward`, left to `m10-verify` by the text)                                                                           |
| 7   | MAJOR    | Host sandbox summary contradicts L09; `~/.koda/` not denylisted | closed | L24b §5.7 Linux row and "Koda's own files on the host", L09 §5.9 "Koda" row, L09 §5.10 agentless row, L09 AC 81, L24b AC 21                                                     | —                                                                                                                                                                    |
| 8   | MAJOR    | Imported archive keeps a host's trust state                     | partly | L02 §5.10 `import.sanitize` "hosts carry no trust", L02 criterion 31, L24b §5.3 item 7, AC 96                                                                                   | L24b §5.3 rule 2 still trusts on `host_key_sha256` alone; the import keeps that column, so `hosts.connect` on an imported host proceeds to authentication, no dialog |
| 9   | MINOR    | `disconnect` clears `failed` / `blocked` / `needs_user`         | closed | L24b §4.1 table last column, first and Triggers bullets, AC 13                                                                                                                  | —                                                                                                                                                                    |
| 10  | MINOR    | Host-key rules: mismatch in test, draft trust, markers, tokens  | closed | L24b §5.4, §5.3 rule 3 and item 6, §5.2 ProxyCommand bullet, AC 97                                                                                                              | —                                                                                                                                                                    |
| 11  | MINOR    | Egress relay details (TCP on Linux, macOS port, `-p`)           | closed | L24b §5.8 `relay`, §5.7 macOS row and egress paragraph, L09 §5.11 / AC 81, AC 109 (manual)                                                                                      | —                                                                                                                                                                    |
| 12  | MINOR    | `local` provider TCP forward open to every host user            | closed | L24b §5.15 "Providers", §2.6 `run/provider-<run_id>.sock`, AC 109                                                                                                               | —                                                                                                                                                                    |
| 13  | MINOR    | Holes in state tables §4.1–§4.4, §4.6                           | closed | L24b §4.1 archive bullet, §3.1 `hosts.archive`, §5.23, §4.2 `unknown` × cancel, §4.3 last column and update failure, §4.4 headers, §4.6 heading, table and paragraph, AC 99     | —                                                                                                                                                                    |
| 14  | MINOR    | §2.6 table omits five paths                                     | closed | L24b §2.6 (rows `core/<version>/`, `runtime/…`, `mcp/pkgs/…`, `trash/`, `core-version`), §5.13 "Unpack", AC 100                                                                 | —                                                                                                                                                                    |
| 15  | MINOR    | Challenge proofs do not cover `meta`                            | closed | L24b §5.14 step 2 (`M` in both HMAC inputs), §11 round 8, AC 98                                                                                                                 | —                                                                                                                                                                    |
| 16  | MINOR    | Re-sent `runs.start` bundle; who drops an unreachable hop       | closed | L24b §2.4 `bundle_sha256`, §4.6 rule 1 and `dispatching` row, §3.4 `host.bundle_mismatch`, §5.15 "Providers" and "Models", AC 98                                                | —                                                                                                                                                                    |
| 17  | MINOR    | Criterion 47 pre-R73; guarantees without a criterion            | closed | L24b AC 47 (reworded), AC 13, AC 97 (jump host), AC 109 (grouped)                                                                                                               | —                                                                                                                                                                    |

## Not closed

### 5. [MAJOR] PTY spawn under the supervisor — partly

L24b is fixed and self-consistent: §5.5 row "`spawn` with PTY options" reads "an **exec** channel
with `pty-req` … and the same fixed string `/bin/sh -s`, never a shell channel; resize by SSH
`window-change`", §5.6 has the PTY variant with the `run/<prc_id>.hb` stamp touched over SFTP, §5.30
and L08 §5.7 follow, and criterion 79 tests it on both tiers.

What remains is one restatement in the document that owns terminals. L20 (the bullet after "PTY
host process", line 889) still reads:

> On hosts, PTYs are an `ssh2` shell channel with a pty; both kinds sit behind
> `Workspace.spawn(argv, { pty: { cols, rows }, cwd, env })` (L08 §5.7).

That is the exact construction the finding showed cannot work (the login shell would interpret the
bootstrap), and it contradicts L24b §5.5 "never a shell channel". An implementer of L20's terminal
module reads L20 first.

Smallest change: in L20 replace "On hosts, PTYs are an `ssh2` shell channel with a pty" with "On
hosts, PTYs are L24b §5.6's PTY variant (an exec channel with `pty-req` and the fixed exec string,
never a shell channel)".

### 8. [MAJOR] Imported archive keeps a host's trust state — partly

The reset is in both documents and they agree column for column (L02 §5.10 "hosts carry no trust",
L24b §5.3 item 7); `link_block = 'needs_user'` stops every background `need`, agent forwarding, the
system transport, the ProxyCommand confirmation, autonomy and the namespace are reset, and L02
criterion 31 and L24b criterion 96 test it. The silent connect of the finding can no longer occur.

What remains: the trust prompt itself. Item 7 keeps the fingerprint ("`host_key_confirmed_at = NULL`
(the fingerprint is kept only to show "previously trusted" in the trust dialog)"), but the rule
that decides whether the dialog appears does not read `host_key_confirmed_at`. L24b §5.3 rule 2:

> If `host_key_sha256` is set: equal → continue; different → `blocked` …

So on an imported host the user's `hosts.connect` (§4.1 `needs_user` × `hosts.connect` →
`connecting` → `verifying`) finds the archive's fingerprint "set", the archive's server presents
that key, and the link goes to `authenticating`: a key the user of this machine never confirmed is
accepted and authentication (a password from the form, or an agent signature) is sent to it. "Kept
only to show 'previously trusted'" and "the host shows 'not trusted'" are then statements with no
rule behind them, and criterion 96 stops at "no TCP connection is attempted before `hosts.connect`",
so it does not catch it.

Smallest change: L24b §5.3 rule 2 → "If `host_key_sha256` is set **and `host_key_confirmed_at` is
not NULL**: …"; rule 3 → "If not set, **or set but not confirmed (an imported host, item 7)**: …
Otherwise `awaiting_trust`: the dialog shows algorithm and fingerprint, and "previously trusted on
another machine" when the stored fingerprint equals the presented one"; add to criterion 96 (and
L02 criterion 31): "after `hosts.connect` the link stops at `awaiting_trust` and the server receives
no authentication attempt until `hosts.trustKey`".

## Notes on closed items (no change required to close)

- **#3.** §3.2's gloss "the run's own bundle for `root`, `worker` and `autonomous`, the nearest such
  ancestor for `sub`" is shorter than §2.4 `grants_run_id`, which also sends a host-decided
  anonymous worker of the caller's own agent to its nearest bundled ancestor. The operative rule in
  §3.2 is "the `home_grants` of the calling run's `grants_run_id` row (§2.4)", and that worker is of
  the same agent, so no cross-agent grant can result. Aligning the gloss ("a `worker` with its own
  bundle") would remove the difference.
- **#6.** `<fixed>` (with `ClearAllForwardings=yes`) is "given to the master and to every client
  command", and forwards are made with `ssh -S <ctl> -O forward`. If OpenSSH applies
  `ClearAllForwardings` to a mux client's command-line forward, Koda's own forwards (§5.9, the
  egress relay, the CLI bridge) would be cleared on the system transport. The text already defers
  "mux-client behaviour of each option" to `m10-verify`; the M10 spike should check this option on
  the `-O forward` client specifically, or the sentence should exempt that client.
