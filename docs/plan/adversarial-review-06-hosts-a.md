# Adversarial review 06 (hosts, part A) — L24b §1–§5.15

## Coverage

Read in full, every line: `AGENTS.md`, L00, RECONCILIATION (all rounds, R1–R90), L24b lines 1–1302
(§1, §2.1–§2.8, §3.1–§3.4, §4.1–§4.9, §5.1–§5.15), L24b §6, §7, §9, §10 (criteria 1–92) and §11,
and `adversarial-review-05-edge.md`.

Read only to check a seam: L24b §5.16 (pull, runs, re-seed), §5.17 (committed spend), §5.18, §5.19
(head and service table), §5.22–§5.28 (first steps), §5.32; L09 §5.9–§5.11; L02 §5.10 (export,
`import.sanitize`, sealing); L03 §5.14 registry; L06 §4.5 adoption text; L08 §5.7 `SpawnOpts`; L18
§2.6 (event names used by §3.3 exist there); L20 (hardened git invocation, config/hook hash). Not
read: L24b §5.16–§5.34 beyond those passages (the other auditor's slice), all other documents.
Nothing was executed.

## Verdict

The review-05 fixes that land in this slice are all in the text and consistent with each other
(§2.4, §2.8, §3.2, §4.4, §4.6 rule 5, §4.8, §5.14, the criteria 85–90). No blocker was found: the
dispatch, tombstone, credential and challenge rules hold under the crash and replay cases tried
against them. Eight defects need a decision. Three are in parts review 05 did not read (§5.1–§5.9):
the SSH channel budget, PTY spawns under the frame supervisor, and the system OpenSSH transport.
Three are state or authorisation gaps in the phase-2 model: a detached mirror leaves a live host
run that nobody can stop, a quick reconnect lands in `busy` for good, and a worker's `home.*` calls
are authorised by another agent's grants. Two are seams with L09 and L02: the host sandbox summary
contradicts its owner and the host's `~/.koda/` is on no denylist, and an imported archive keeps a
host's trust state. Every fix below reuses a mechanism the spec already has.

## Counts

| Severity | Count |
| -------- | ----- |
| BLOCKER  | 0     |
| MAJOR    | 8     |
| MINOR    | 9     |

## Review 05 closure

Checked in this slice and closed: edge5 #1 (§2.8 deletion rule, `removed_at`, §4.6 rule 5 "in any
state, including removed rows not yet deleted", criterion 85), #2 (`runsHead` on the watch row,
`hostlink.runs.after` as the one feed, criterion 86), #3 (§3.2 rows `home.mcp.call` and
`home.vault.requestFill`, criterion 87), #4 (§2.8 `host_home_calls` prune rule, `ackedSeq` /
`storedThrough`, criteria 70–71), #5 (`schemaVersion` in the challenge `meta`, criterion 76), #6
(§4.8 `unknown` column and rule 2, criterion 59), #9 (§4.4 last paragraph, §5.14 step 2 last bullet
and step 3, criterion 88), #10 (as far as §5.7 and §7 restate it), #11 (§2.6 `desk.sock`,
`dev.koda.desk.<ns>.plist`), #13 (§2.4 retention), #14 (R79 wording). The merge list at the end of
review 05 is applied (derived install state, one challenge, sequence ack).

Not closed or regressed: none. Two leftovers of those fixes are cosmetic and listed in finding 13
(the §4.4 column headers still place `host.link_busy` and the major check at `hello`; the §4.6
heading still says "one row per root run").

## Findings

### 1. [MAJOR] A detached mirror leaves its host run alive, unstoppable and non-terminal on the desktop

**Where:** L24b §4.5 ("`detached` is final for that session: it stays readable and every command on
it returns `run.invalid_transition`. Its non-terminal mirrored runs are shown "Disconnected"; their
state is no longer updated"), §4.6 (no event for a detached mirror), §4.7, §5.10 ("5 min before
`credentials_expire_at` it sends new values for active runs"), §5.17 ("While a host run is
non-terminal … committed spend"), §5.11, §5.27 ("The host is not trusted again until the user
re-seeds").

**Problem:** Detach has six causes. For `invalid_page` and `foreign_id` the host Core is still
running the run. After the detach:

- `runs.stop` is one of "every command", so it is refused. The run keeps calling the model with the
  credential it holds, and the only ways to stop it are the global kill switch or `hosts.forget`.
- The `host_runs` row stays `accepted`, so the desktop keeps refreshing credentials to a host that
  §5.27 says is no longer trusted.
- The local `runs` row never reaches a terminal state and the `host_runs` row never reaches `ended`.
  The run holds a `concurrency` slot (§5.11), keeps the agent's `taskLimit` occupied, keeps
  `hosts.update` and `hosts.forget` at `host.busy`, and its cap stays in committed spend for every
  budget it counts against. With `concurrency = 2` and two runs active when a `foreign_id` detaches
  "every mirror of that host", nothing can be dispatched to the host again, including the re-seeded
  session.
- A `pending` proxied approval copy (§4.7) of that run has no transition and stays a needs-you item
  that cannot be answered.

For `data_dir_changed`, `session_unknown` and `host_removed` the host run is gone, and the same
desktop rows stay non-terminal for the same reason.

**Fix:** L24b §4.5 and §4.6, reusing the tombstone path. On every transition to `detached`, in the
same transaction, each non-terminal `host_runs` row of that mirror moves to `tombstoned`: the local
run becomes `cancelled` with `error_code = 'host.mirror_invalid'` (the event is appended by the
desktop to the detached session's local copy, which no longer receives host events), and
`pending_control = 'stop'` is owed when `start_sent_at` is set. `tombstoned` × stop answered
(`known` true or false) → `ended` as today. §4.6 rule 3 already stops credentials for a
`tombstoned` row; §5.10 adds "and never for a run of a detached mirror". §4.7 gains the column
"mirror detached" → `resolved` (reason `mirror_detached`). §4.5 keeps "every command returns
`run.invalid_transition`" for writes and names the stop as done by the detach itself. Add a
criterion: a page with a foreign id arrives while a host run is live → the host run is stopped by
the owed `runs.control(stop)`, no credential refresh is sent after the detach, the local run is
`cancelled`, the host's slot is free and committed spend drops to the mirrored rows.

### 2. [MAJOR] A reconnect within 45 s gets `host.link_busy` from the desktop's own dead link, and `busy` has no way out but the user

**Where:** L24b §5.14 step 3 ("a second connection whose `proofD` verifies while one is live gets
`host.link_busy`") and step 6 ("no pong for 45 s → Core link `absent`", stated for the desktop
only), §4.4 ("`frozen`, `busy`, `core_down`: leave on SSH link loss or user action"), §5.11
("`power.resumed` and `network.changed` reset the schedule and try at once"), §6 row "Second
desktop on the same namespace" (banner "Use a new namespace").

**Problem:** A Wi-Fi roam, a VPN reconnect or a short sleep kills the desktop's TCP connection. The
desktop reconnects at once (`network.changed`), in one or two seconds. On the host, the old sshd
session and the WebSocket through it are still open: nothing has told the host Core the peer is
gone, and the text gives the host no timeout at all (step 6 names only the desktop's state). The
new connection proves `K`, the host still counts the old link as live, and answers
`host.link_busy`. The Core link is now `busy`, which is left only by an SSH link loss or a user
action; the banner offers `resetNamespace`, which detaches every mirror of the host. An ordinary
network change therefore ends, as written, in a stuck link and a prompt to destroy the mirrors.
Criterion 37 tests only the two-desktop case.

Separately, §4.4 has no event that leaves `absent` while the SSH link stays `online` (the host Core
exited or the WebSocket alone closed): "SSH `online`" is the only column into `probing`, and the
sentence "the next attempt follows the §5.11 backoff" has no column.

**Fix:** L24b §5.14 and §4.4, no new mechanism:

- Step 6 applies to both ends: the host closes a link with no pong for 45 s.
- Step 3: when a second connection's `proofD` verifies while a link is live, the host pings the
  live link with a 5 s deadline. No pong → the old link is closed and the new one becomes the
  namespace's link. A pong → `host.link_busy` (the real second desktop of §5.22).
- §4.4: add the column "backoff timer (§5.11)" — `absent` (SSH `online`) → `probing`, and `busy` →
  `probing`, so a `busy` that was a race clears itself. `frozen` and `core_down` keep "user action".
- Criterion: drop the SSH connection without closing it on the host side (packet drop), reconnect
  after 2 s → `linked` within 10 s and no `host.link_busy`; a real second desktop still gets it.

### 3. [MAJOR] A worker's `home.*` calls are authorised by the caller's root grants, not by the worker's own bundle

**Where:** L24b §2.4 `root_run_id` ("the run whose `home_grants` authorise it: itself for `root` and
`autonomous`, the caller's root for `worker` and `sub`"), §2.4 `home_grants` ("`sub` rows use their
root's" — so a worker row has its own), §3.2 check paragraph ("`rootRunId` is a `host_runs` row …
of kind `root`, `worker` or `autonomous`"; "the tool is in the root's `home_grants`; and the target
… is one `home_grants` names"), §5.15 `home` row, §5.32 ("builds a worker bundle (§5.15) for the
target agent … `root_run_id` = the caller's root"), §5.19 ("as for a local run of the calling
run's agent"), §7 row "A host run reaches desktop tools beyond its grants".

**Problem:** Three statements name three different rows. Under §2.4 and §5.32 a worker of agent B
under a root of agent A carries `root_run_id` = A's root, so §3.2 checks B's call against A's
`home_grants`: A's memory scope, A's knowledge items, A's vault login entries, A's desktop MCP
servers. B's worker can then ask for a fill of a login only A may fill, or call a desktop MCP tool
only A was granted (the L09 decision "as B" decides mode and class, not which agent holds the
grant), while B's own memory scope and tools, which the worker bundle's `home` field lists and
§2.4 copies to the worker row, are refused because they are not in A's grants. §3.2 also accepts
kind `worker` as a `rootRunId`, which §2.4 makes impossible (no row has a worker as its
`root_run_id`). Criterion 92 covers only the task tools, where the target is the shared task.

**Fix:** L24b §2.4, §3.2, §5.19 and §7, one rule: grants come from the nearest row that has its own
bundle. §2.4 adds `grants_run_id` — the row itself for `root`, `worker` and `autonomous`, the
nearest such ancestor for `sub` (from the header's `parentRunId`) — and `root_run_id` keeps its
other meaning (the tree root, for caps, the fan-out count and L21). §3.2: "`rootRunId` is the tree
root (kind `root` or `autonomous`) …; the tool and the target are checked against `home_grants` of
the calling run's `grants_run_id` row". §5.15 `home` row lists every target kind the check names
(skill ids, routine ids, worker agent ids, desktop MCP servers and tools are missing from it
today). Criterion: a worker of B under a root of A is refused `home.mcp.call` to a server only A
holds and `home.vault.requestFill` for an entry only A may fill (`rpc.forbidden`,
`host.home_denied`), and its `remember` writes B's scope.

### 4. [MAJOR] Ten session channels per host are shared by long-lived and short-lived work, and the queue has no bound, priority or way out

**Where:** L24b §5.1 ("One SSH connection per host … ≤ 10 channels open at once per host (OpenSSH
`MaxSessions` default); extra requests queue"), §2.1 `concurrency` (1–16 runs), §5.5 table (`exec`
abort "→ `kill -TERM -<pgid>`"), §5.6 (streaming spawns hold a channel for the life of the
process), §5.7 (CLI runtimes, MCP servers, terminals), §8 ("exec channels pooled up to 10").

**Problem:** A streaming spawn keeps its channel until the process ends: each agent CLI, each MCP
stdio server, each terminal (`tmux attach` client), each native watcher (`inotifywait -m`), plus
the SFTP session. Three coding sessions with a CLI, a terminal and a watcher each are nine
channels; SFTP is the tenth. Every later `exec` queues behind channels that never close: tool
calls of all runs on the host, the 60 s metrics sample, the reconnect collection of §5.6 step 5
and the abort itself, which is a new `kill` exec. A user pressing Stop then cannot kill the
command, and the runs neither fail nor hold: no state covers "waiting for a channel". With
`concurrency` up to 16 the limit is reached by configuration the UI offers. No criterion exercises
the limit.

**Fix:** L24b §5.1 (and §8's line), keeping every capability:

- `MaxSessions` is per connection. Long-lived channels (streaming spawns, PTYs, watchers) beyond
  six on a connection go to a further SSH connection to the same host, with the same pinned key
  and authentication, at most four connections; "one SSH connection per host" becomes the default
  case. The system transport opens a further master the same way.
- Two channels of the first connection are reserved for control work (abort, reconnect collection,
  supervisor kill) and never used by a tool call.
- A request that waits 30 s for a channel fails with retryable `host.busy` instead of queueing
  without end; a streaming spawn that finds every connection full fails the same way.
- Criterion: with 12 long-lived processes on a host, a tool `exec` completes and an abort kills its
  process group within 5 s.

### 5. [MAJOR] A PTY spawn cannot run under the frame supervisor as written

**Where:** L24b §5.5 ("fixed exec string `/bin/sh -s` … everything variable on stdin"; table row
"`spawn` with PTY options: streaming mode on a shell channel with `pty-req`"), §5.6 streaming mode
("an MCP stdio server, an agent CLI or a PTY"; "A streaming spawn is never started without one";
item 2 "The channel's stdin carries a frame stream, not raw bytes: `data` frames are written to
the child's stdin, `heartbeat` frames arrive … every 5 s"; "with `tmux` the supervisor wraps only
the `tmux attach` client"), §5.7 Terminals, L08 §5.7 `SpawnOpts.pty`.

**Problem:** Three rules exclude each other for terminals and sign-in terminals (phase 1):

- A **shell channel** has no command: the login shell (fish, csh, nushell) runs interactively and
  would interpret the bootstrap script, which is what the fixed `/bin/sh -s` exec string exists to
  prevent.
- With `pty-req` the channel's stdin is the terminal. If the supervisor reads frames from it and
  writes `data` frames to the child's stdin, the child's stdin is a pipe, and `tmux attach`, a
  shell or a CLI login refuses to start without a terminal. If the child owns the terminal, no
  frame and no heartbeat can travel on it. A tier-2 `/bin/sh` supervisor cannot allocate a second
  pty.
- The frame set (`data`, `heartbeat`, `close`) has no resize; the row passes `cols`, `rows` only at
  start, while L20's `code.resizeTerminal` exists.

So either the 15 s heartbeat rule ("nothing a streaming spawn starts outlives the link") or the
terminal itself is lost. §5.30 repeats the row for Windows.

**Fix:** L24b §5.5 and §5.6, a PTY variant built from parts already there:

- The request is an **exec** channel with `pty-req` and the same fixed string. The bootstrap script
  is sent first with echo off (`stty -echo` as its first line) and ends by starting the supervisor,
  after which the terminal belongs to the child: raw bytes both ways, resize by SSH
  `window-change`.
- No frames on a PTY channel. The supervisor (either tier) kills the process group on `SIGHUP`
  (sshd closes the pty when the connection ends; item 3 already lists it) and when the heartbeat
  stamp `run/<prc_id>.hb` is older than 15 s. The stamp is the one tier 2 already uses; for PTY
  spawns the desktop touches it every 5 s through the host's open SFTP session (`setstat` of the
  mtime), so a half-open connection is still caught.
- §5.6's first sentence lists the two carriers (frames for pipes, stamp for PTYs); §5.30 follows.
- Criterion 79 gains: a terminal without tmux and a sign-in terminal are gone within 15 s of a
  silent link loss on both tiers, and a resize reaches the child.

### 6. [MAJOR] The system OpenSSH transport runs with the user's session directives, so agent commands can receive the forwarded agent and the fixed exec string can be replaced

**Where:** L24b §5.2 "System OpenSSH transport" (the `ssh -M -N -o ControlPath=… -o
ControlPersist=no -o BatchMode=… -o StrictHostKeyChecking=yes -o UserKnownHostsFile=…` line;
"Everything above the transport — drivers, durable commands, secrets policy, audit — is
identical"), §5.2 agent forwarding ("to nothing else: agent shell commands, shell jobs, MCP servers
and terminals never get it"), §5.5 invariants, §7 rows "Forwarded SSH agent used by agent code on
the host" and "Remote shell injection through tool arguments" ("no SSH `env` requests").

**Problem:** The command line overrides the control path, batch mode and host-key options and
nothing else. The opt-in statement covers local commands (`Match exec`, `LocalCommand`,
`ProxyCommand`). It does not cover directives that change what reaches the host:

- `ForwardAgent yes` (common under `Host *`): the master holds the agent socket (the spawn passes
  it) and every multiplexed session requests forwarding, so every agent shell command, shell job,
  MCP server and terminal on the host gets a usable `SSH_AUTH_SOCK`. Tainted code on the host can
  then authenticate as the user to other machines. `agent_forwarding = 0` on the host row changes
  nothing. Criterion 8 runs on the built-in transport only; criterion 61 does not test it.
- `RemoteCommand` replaces the fixed exec string; `RequestTTY yes` turns the stdin script into
  terminal input.
- `LocalForward`, `RemoteForward` and `DynamicForward` are established by the master (the text
  says they are ignored only "by the built-in transport"), binding ports Koda does not track, and
  with `ExitOnForwardFailure` they end the master.
- `SendEnv` and `SetEnv` make the SSH `env` requests §7 says never happen.
- Interactive prompts and vault secrets: with `BatchMode=no` and no terminal, `ssh` can ask only
  through `SSH_ASKPASS`; the text names no carrier for the passphrase, password or OTP form.

**Fix:** L24b §5.2. The master and every client command add `-o ForwardAgent=no -o ForwardX11=no
-o ClearAllForwardings=yes -o RemoteCommand=none -o RequestTTY=no -o PermitLocalCommand` as the
opt-in allows, plus `-T`; the git call of the agent-forwarding consumer is the only command that
passes `-o ForwardAgent=yes`, and only with `agent_forwarding = 1`. Before the first connect and
at each connect the Core reads `ssh -G <alias>` with the same options and refuses with
`host.ssh_config_unsupported` (naming the directive) when the effective configuration still has
`sendenv`/`setenv` entries or a `remotecommand`. Prompts are served through `SSH_ASKPASS` with
`SSH_ASKPASS_REQUIRE=force` pointing at a Koda helper that answers from the vault or the
`hosts.connect` form (exact option spellings: `m10-verify`). Criterion 61 gains: with `ForwardAgent
yes` and `RemoteCommand` in the fixture config, a tool command on the host sees no
`SSH_AUTH_SOCK`, criterion 8 passes on the system transport, and the alias with `SendEnv` is
refused.

### 7. [MAJOR] §5.7's summary of the host sandbox profile contradicts L09 twice, and the host's `~/.koda/` is on no denylist

**Where:** L24b §5.7 sandbox table, Linux row ("binds of the session roots read-write, the rest
read-only, the L09 §5.9 denylist masked, `--unshare-all --share-net` only when the call may use the
network") and the paragraph "Egress on a sandboxed agentless host" ("its own network namespace
(`--unshare-net`) … a program that ignores proxy variables has no network at all"); L09 §5.10
("The rest of the home directory … is **not** readable"; agentless row: network "through the
desktop's egress proxy … Allow once runs that one call with the host's network unconfined"); L09
§5.9 denylist row "Koda" ("the data directory and everything in it (… CLI homes …)"); L24b §2.6
(`cli/<crd_id>/`, `run/rts/<prc_id>/`, `run/egress-<prc_id>.sock`, `bin/<sha256>/`, `vault.key`
beside `data/`).

**Problem:**

- **Network.** The table row gives a call with the `network` grant `--share-net`, the host's own
  network with no allow-list. The next paragraph, L09 and criterion 21 require a private network
  namespace whose only exit is the relay. An implementer following the table row ships a sandbox
  whose egress allow-list does not apply to exactly the calls that have network.
- **Read scope.** "The rest read-only" makes the whole home directory readable. L09's profile, which
  this row says it applies, makes the rest of the home directory unreadable.
- **Koda's own files on the host.** L09's denylist names the desktop data directory. On a host the
  equivalents live in `~/.koda/`, outside any "data directory": `n/<ns>/cli/<crd_id>/` holds the
  vendor CLI logins made on the host (the "CLI homes" the desktop denies), `run/rts/<prc_id>/` the
  bridge token of each running CLI, `run/egress-<prc_id>.sock` another process's egress relay, and
  on a remote-core host `vault.key` sits beside `data/`, not in it. Under the "rest read-only"
  reading a tainted sandboxed `execute` reads a CLI login and sends it to an allow-listed host, or
  connects to another process's egress socket and gains the network its own grant withheld. Under
  L09's reading the same holds for any agent whose read roots or `sandboxReadExtra` cover the home
  directory, and the file tools' denylist check passes too.

**Fix:** L24b §5.7: replace the parenthesis with "the profile of L09 §5.10 for the host's paths:
write and read scope as there (the rest of the home directory is not readable), always its own
network namespace; `--share-net` only for the one call of an `egress` approval's "Allow once" on a
host without the relay". L09 §5.9 denylist, row "Koda": add "on an SSH host, `~/.koda/`
(`%USERPROFILE%\.koda\`) and everything in it", and L09 §5.10 (agentless row) names the three
exceptions bound into a sandboxed command: `~/.koda/bin/<sha256>/` and `~/.koda/runtime/` read-only,
and that command's own `egress-<prc_id>.sock`. Criterion 21 gains: inside the sandbox
`~/.koda/n/<ns>/cli/` and another process's `egress-*.sock` do not exist, and `read_file` on a path
under `~/.koda/` is refused `guardrail.denylisted_path` with the home directory as a read root.

### 8. [MAJOR] An imported archive keeps a host's trust state: pinned key, system-transport opt-in, agent forwarding, ProxyCommand confirmation, autonomy

**Where:** L24b §2.1 (`host_key_sha256`, `host_key_confirmed_at`, `proxy_command_sha256`,
`transport`, `agent_forwarding`, `autonomy`, `autonomy_ack_version`, `managed_runtimes`,
`namespace`, `core_state`), §5.2 ("A host is created by the user only"), §5.3 ("only
`hosts.trustKey` with the identical fingerprint proceeds"); L02 §5.10 `import.sanitize` ("an archive
is untrusted input that could otherwise start code"; its list resets rules, grants, MCP consent,
automations, `host_installs` — and no `hosts` column); L03 §5.14 registry (no `hosts` row).

**Problem:** Every trust decision of this document is a column of `hosts`, and each is granted only
by a `local-only` command with a dialog. An archive carries them as found. A crafted or merely
foreign archive holds a host row with an address, a `host_key_sha256` with `host_key_confirmed_at`
set, `auth = 'agent'` and `agent_forwarding = 1`, and a conversation targeting it. After import the
first message in that conversation connects with no trust prompt (the key "matches"), runs the
workspace on that machine, and Koda's git calls there export the user's SSH agent to it. The same
archive can carry `transport = 'system-ssh'` (the opt-in of §5.2 never shown on this machine),
`proxy_command_sha256` (a confirmation never given here), `autonomy = 'on'` with an acknowledged
version, and consented `managed_runtimes`. It also carries the source machine's `namespace`, so a
remote-core host is reached as the same namespace as the machine that made the archive (§5.22 names
this only for a restore).

**Fix:** L02 §5.10 `import.sanitize` adds one step, and L24b §5.3 states it: for every `hosts` row
of kind `ssh`, set `host_key_confirmed_at = NULL` (the fingerprint is kept only to show "previously
trusted" in the trust dialog), `proxy_command_sha256 = NULL`, `transport = 'ssh2'`,
`agent_forwarding = 0`, `autonomy = 'off'` with the acknowledgement columns NULL, `boot_service =
'none'`, `managed_runtimes = '{}'`, `core_state = 'none'`, `core_version = NULL`, a fresh
`namespace`, `link_block = 'needs_user'`; delete `host_forwards`, `host_sync`, `host_runs`,
`host_vault_index`, `host_delegations` and `host_home_calls` rows, and set every mirror session
`detached` (`namespace_reset`). A restore on the same machine keeps them as today. L02 criterion 31
gains the host row: after import the host shows "not trusted", a `need` stops at `needs_user`, and
no connection is attempted before `hosts.connect`.

### 9. [MINOR] `disconnect` leaves `failed`, `blocked` and `needs_user` for `idle`, against the rule that only named user actions clear a block

**Where:** L24b §4.1 table, last column (`blocked`, `failed`, `needs_user` × "disconnect / archive"
→ `idle`), the first bullet ("cleared only by the user actions in the table … no background work
ever retries a rejected password or a changed key"), the Triggers bullet ("`disconnect`, archive —
`local-desktop`"), §3.1 (`hosts.disconnect`: `remote-allowed`), criterion 13.

**Problem:** From `failed`, `hosts.disconnect` gives `idle`, and `idle` × `need` gives `connecting`:
the next queued run sends the rejected password again, which the bullet and criterion 13 forbid. A
paired device may call `hosts.disconnect` and then send a message to a session on that host, once
per attempt. The Triggers bullet and §3.1 also disagree on who may disconnect.

**Fix:** §4.1: the three cells become "— (block kept)" for `disconnect`; archive closes the link
and keeps `link_block`. The Triggers bullet reads "`disconnect` — `local-desktop` or a device".
Criterion 13 adds "nor after `hosts.disconnect`".

### 10. [MINOR] Host-key rules leave three cases open: a mismatch in `hosts.test`, trusting a draft, and known_hosts markers

**Where:** L24b §5.4 ("an unknown key stops the test with `awaiting_trust` so the user can confirm
and re-run"), §3.1 (`hosts.test` takes `{ draft }`; `hosts.trustKey` and
`hosts.confirmProxyCommand` take `{ id }`, "must equal the presented key"), §5.3 rule 3, §5.2
(`%h`, `%p`, `%r` expansion).

**Problem:** (a) Only an unknown key is said to stop the test; for `known: 'mismatch'` the next
listed step is authentication, which would send a password to the server §5.3 rule 2 says receives
nothing. (b) A draft has no id, so its key cannot be trusted and its ProxyCommand cannot be
confirmed; "the presented key" is not tied to any stored value, and criterion 1 says the test
stores nothing. (c) Rule 3 accepts "a matching key" in known_hosts without saying that an
`@revoked` line refuses the key and an `@cert-authority` line is not a match. (d) ProxyCommand
tokens other than `%h`, `%p`, `%r` are neither expanded nor listed as unsupported.

**Fix:** §5.4: "an unknown or mismatching key stops the test before authentication". §5.3: the
fingerprint `hosts.trustKey` compares is the one presented in the latest `hosts.test { id }` or
connect attempt for that host, held in memory; a draft is created first, then trusted and tested by
id (the dialog does this in one flow). Rule 3: `@revoked` → `blocked`; `@cert-authority` lines are
ignored. §5.2: an alias whose ProxyCommand uses another token lists it in `unsupported`. Add a
criterion for `hosts.trustKey` with a non-matching fingerprint (`host.key_mismatch_unconfirmed`)
and for a mismatch in `hosts.test` (no authentication attempt).

### 11. [MINOR] Egress relay details: TCP relay on Linux, an unauthenticated loopback port on macOS, and a profile "never in argv" passed with `-p`

**Where:** L24b §5.7 "Egress on a sandboxed agentless host" and the macOS table row ("`sandbox-exec
-p <profile>` … the profile travels in the stdin script, never in argv"), §5.8 ("`relay` is true
when … stream-local or TCP remote forwarding allowed and, on Linux, `koda-netbridge` verified"),
criterion 66; L09 §5.11 (browser listeners have "its own per-context token in the proxy
credentials").

**Problem:** (a) On Linux the relay is a socket bound into the network namespace; a TCP forward on
the host's loopback is not reachable from inside it, so "or TCP" cannot produce a relay, and
criterion 66 already expects `relay: false` without stream-local forwarding. (b) On macOS the relay
is a TCP port on the host's loopback for the life of the command: any other user of the host can
use the desktop's egress proxy with that run's allow-list. (c) `-p` takes the profile as an
argument, so it is in argv.

**Fix:** §5.8: "`relay` — Linux: stream-local forwarding allowed and `koda-netbridge` verified;
macOS: TCP remote forwarding allowed". §5.7 macOS: the proxy variables carry a per-forward
credential and the desktop proxy refuses a connection on that forward without it (the mechanism of
L09 §5.11's browser listeners). The macOS row drops "never in argv" or passes the profile with
`-f /dev/stdin`-style input (`m10-verify`); it holds paths, not secrets.

### 12. [MINOR] A `local` provider reached through a TCP remote forward is open to every user of the host

**Where:** L24b §5.15 "Providers" ("reached through an SSH remote forward of that port opened for
the run (the host sees `127.0.0.1:<forwarded>` …)").

**Problem:** A local model server (no authentication by design) becomes reachable on the host's
loopback by any host user and by any command of any run on that host for as long as the run lives,
outside the ledger.

**Fix:** §5.15: the forward is a stream-local remote forward to a socket in `run/` (0600), as §5.7
does for egress, and the host Core connects to the socket; where sshd refuses stream-local
forwarding the TCP forward is used and the host card says so.

### 13. [MINOR] Small holes in the state tables of §4.1–§4.4 and §4.6

**Where and fix, each a one-cell change:**

- §4.1 and §5.23: "Archiving closes the link and the host accepts no further `need`", while §5.23
  has an archived host "reconnecting with backoff only to run the owed cleanup". Add the owed
  cleanup as the one `need` an archived host with `cleanup_pending = 1` accepts.
- §3.1 `hosts.archive` fails `host.in_use` listing automations, while §2.8 and §4.8 have the
  removal reason `host_archived`. State which: either archive proceeds and removes installs
  (`host_archived`), with `host.in_use` only for runs and worktrees, or the reason is dropped.
- §4.2: `unknown` × cancel is "—"; a cancelled shell job found alive at reconnect is then
  re-attached. Make it "`killed` on reconnect", as `detached`.
- §4.3: no event returns to `none` (`hosts.forget`, `resetNamespace`), and a failed **update** lands
  in `install_failed` although the previous version (`core-version` "<current> <previous>") still
  runs. Add both.
- §4.4: column headers "hello: contract major differs" and "hello: `host.link_busy`" name `hello`,
  but §5.14 decides the major at `system.v1.version` and `link_busy` at the challenge.
- §4.6: the heading says "One row per root run", §2.4 has four kinds. A `tombstoned` row with
  `start_sent_at` NULL has nothing owed and no event to `ended`: make that cell `ended`. A
  `rejected` row keeps `input_json`, so §5.25 shows its message as "sending" for good: clear it or
  show it as failed with the host's code. The dispatch condition omits the desktop kill switch:
  with it engaged a waiting row is sent, refused `guardrail.killed`, and the run **fails** instead
  of staying paused (R90); add "kill switch not engaged" to the `outbox` → `dispatching` event.
  `accepted` × "`runs.control(stop)` answered" does not say `pending_control` is cleared.

### 14. [MINOR] §2.6 claims to own "who writes each file" but its table omits five paths

**Where:** L24b §2.6 (R73 single owner) — tree entries `core/<version>/`, `runtime/<kind>-<version>/`,
`n/<ns>/mcp/pkgs/`, `n/<ns>/trash/`, `n/<ns>/core-version` have no table row; §5.13 ("an existing
complete directory is reused").

**Problem:** Helpers under `bin/` are verified at every first use per connect; the shared
`core/<version>/` a second namespace reuses is verified by nobody after the first unpack, and
"complete" has no test. Who empties `trash/`, and when, is not stated.

**Fix:** add the five rows. For `core/<version>/`: written by the install job, complete when a
`.complete` marker holding the tarball's SHA-256 exists, marker compared with the build manifest
before each start, removed per §5.22. For `trash/`: L08's retention.

### 15. [MINOR] The challenge proofs do not cover `meta`

**Where:** L24b §5.14 step 2 (`proofS`/`proofC` = HMAC over `L ‖ ctx ‖ nonceC ‖ nonceS ‖ role`;
`meta { contractMajor, schemaVersion }` sent beside them; "the host acts on them … only after
`proofD` has verified").

**Problem:** The host quiesces on the desktop's `meta` once `proofD` verifies, but `proofD` says
nothing about `meta`: the values acted on are not authenticated by the proof that gates them. On
the Unix-socket path nothing can alter them; on the Windows loopback fallback the property rests on
the port alone.

**Fix:** include both sides' `meta` (canonical encoding, length-prefixed) in both HMAC inputs. No
new message.

### 16. [MINOR] §5.15 leaves two bundle rules open: what a re-sent `runs.start` carries, and who drops an unreachable hop

**Where:** L24b §2.4 `bundle_sha256` ("set when the bundle is built"; no reader), §4.6 rule 1, §5.25
"Dispatch", §5.15 "Models" ("A hop the host cannot reach at dispatch (checked from the host) is
left out") and "Providers" ("checked at dispatch from the host"), §3.2 ("This table is the complete
list").

**Problem:** (a) The desktop does not keep the bundle, only its hash and the copies (`home_grants`,
`model_ids`, caps). A `runs.start` repeated after a timeout on a live link can be rebuilt from
changed agent settings; the host answers with its first acceptance and runs the first bundle, while
the desktop's copies describe the second, and those copies are "the only input" of the `home.*`
check and of L21's model check. (b) No link procedure lets the desktop ask the host about
reachability before it builds the bundle.

**Fix:** (a) §4.6 rule 1: the copies and `bundle_sha256` are written once, at the first build; a
repeat sends a bundle with the same hash (rebuilt from the same snapshot, or kept in memory until
acceptance), and `runs.start`'s answer returns the accepted bundle's SHA-256, which the desktop
compares; a difference stops the run (`runs.control(stop)`) and fails it. (b) §5.15: the host Core
checks reachability when it accepts `runs.start`, drops an unreachable fallback hop from its
working chain (the bundle is unchanged) and emits `model.fallback_blocked`; an unreachable primary
with no reachable hop rejects the start with `host.provider_unreachable`.

### 17. [MINOR] Acceptance criteria: one asserts the pre-R73 mechanism, and several guarantees of this slice have none

**Where:** L24b §10.

**Problem and fix:**

- Criterion 47 ("after a link drop its process group is killed on reconnect (start time checked)")
  describes the pre-supervisor behaviour; under R73 the group is gone within 15 s without a
  reconnect (criterion 79). Reword to "is gone within 15 s; with the supervisor killed first
  (fixture), the group is killed at reconnect".
- No criterion for: `link_block` surviving a Core restart for `blocked` and `needs_user` (13 covers
  `failed` only); a jump host's key mismatch blocking its target; `keep_connected = 0` closing the
  link 10 min after last use; the 32-forward limit (`host.forward_limit`); credential refresh 5 min
  before expiry and `host.credential_expired` while the link is down (§5.10); credentials zeroed
  10 min after the run (§5.10); `host.bundle_too_large`; `runs.start` rejected → run `failed` with
  the host's code (§4.6); Core link `core_down` after three failed starts (§4.4); the `local`
  provider forward (§5.15); Seatbelt egress on a macOS host (manual list only names "Seatbelt
  wrapping"). Add one criterion each, or one grouped criterion per section.
