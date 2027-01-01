# M10 team brief

Read the [work breakdown](m10-work-breakdown.md), decisions R4458 to R4491, then the sections that
§4.1 of the breakdown names for you in [L24](../spec/logic/L24-remote-access.md) or
[L24b](../spec/logic/L24b-remote-hosts-ssh.md). The work of one wave starts from the same commit,
after the freeze of contract 0.11.0, the five migrations, the ports of §3.4 and the test means of
R4468 to R4472.

The coordinator owns `src/contracts`, the migrations, `core/api/compose.ts`, the router, build
entries, dependencies, workspace files, CI jobs, `Kernel`, the shared test means and the evidence
index. Ask before you need a change there.

## What exists

- `packages/noise` has `Initiator`, `Responder`, `Transport` and `sasOf`, checked against three
  published vectors. It has no socket and no storage.
- `test/fake-ssh` is an SSH server and an agent inside the test process. It writes down each sign-in
  and request, and its link can be cut, frozen or slowed. Attach the listeners of a channel in the
  callback of `exec`, because a short command ends in the same packet.
- `test/ssh-container` has OpenSSH on Debian 11 without a network. Its suites are `*.ssh.ts` in
  `src/core` and run with `pnpm test:ssh`. They are skipped without Docker, and CI fails then. A
  case that needs an init uses `it.runIf(privileged)` and counts from the job `ssh` only.
- `test/ssh-windows` prepares the OpenSSH Server of the hosted runner for each default shell. Its
  suites are `*.ssh-win.ts` in `src/core` and run in the job `ssh-windows` only.
- The two Cores of R4471 and the host clock of R4472 come with the first merge of C1.

## Rules

1. **Nothing listens by itself.** With remote access off there is no socket, timer or process. With
   it on, no listener without TLS leaves loopback. A test server binds 127.0.0.1 only.
2. **A host and a device are strangers.** Parse every frame, page, file and exit line with Zod. A
   host can say what happened in a run. It cannot say what it is allowed to do, what an approval was
   about or what a home call may reach.
3. **Secrets have one path.** A credential goes over the encrypted link or an exec channel's input.
   It never appears in a command line, an environment dump, a log, an event, an error or a file,
   except the host vault of L03 §5.1.1. Prove it with a canary at each stop.
4. **Trust is a decision of a person.** No code accepts a host key, a `ProxyCommand`, a device or a
   weaker mode alone. A changed key blocks the link before any authentication.
5. **A lost reply is normal.** Each command that changes something has a stable id and can be sent
   twice. Test the cut before the request, after it and before the reply.
6. **The host stops without the desktop.** Every process, lease and forward has an owner and an end
   that needs no link. A process that outlives its limit is a defect, not a cleanup task.
7. **A fake is not a host.** Read R4461 and §4.3 of the breakdown before you write "passes". A
   criterion of that section counts from its CI job only.
8. **Never weaken a rule to make a test easy.** No switch for unverified certificates, unknown keys
   or loopback in the guarded client. If a rule blocks a test, report it.

## Wave 1

Merge A1, B1, then the first part of H. Each begins with its spike and writes what it saw in
`docs/research/spikes/` before the module.

| Owner | Folder                                                             | Cases                                                                 |
| ----- | ------------------------------------------------------------------ | --------------------------------------------------------------------- |
| A1    | `core/remote`: server, channel, pairing, devices. `packages/noise` | L24 AC 1, 2, 4 to 12, 16, 20, 21, 27, 40. L02 AC 38. L22 AC 30.       |
| B1    | `core/hosts`: registry, `ssh`, probe                               | L24b AC 1 to 6, 13, 14, 18, 19, 25, 49, 96, 97. L02 AC 31. L22 AC 28. |
| H     | `helpers/`, bundle scripts, `core/hosts/install`                   | L24b AC 27, 66, 100.                                                  |

- **A1.** Use `packages/noise` on both sides. Requests pass one gate in the
  order of L24 §5.3 to §5.6: `Host`, `Origin`, handshake, device, scope. No RPC message is read
  before the handshake ends. Pairing has its state machine in a pure function. The client in the
  renderer uses the same package and keeps its key in the browser's own store.
- **B1.** `ssh2` is used in `core/hosts/ssh` and nowhere else. The connection manager gives channels
  by class and keeps two for control. The parser of `~/.ssh/config` is compared with `ssh -G` on the
  same files, and a directive that it cannot honour is listed in `unsupported`. It never runs `Match
exec` or `LocalCommand`. The probe is one script for each platform, and its output is parsed as
  untrusted text.
- **H, first part.** Build the C helpers without warnings and with their vectors. Build the Linux
  bundle on Debian 11, then install it in the container: size, SHA-256, signature when the manifest
  has a key, unpack into a new folder, rename, `.complete`. An archive with a flipped byte is
  refused before it is unpacked.

## Wave 2

Start after wave 1 merges. Merge A2, B2, then the second part of H.

| Owner | Folder                                                                 | Cases                                                                                                         |
| ----- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| A2    | `core/remote`: push, on-device check, input grants                     | L24 AC 13 to 15, 17 to 19, 30, 31, 36, 37, 39. L01 AC 25. L03 AC 56. L06 AC 66. L09 AC 19. L25 AC 24, 25, 32. |
| B2    | `core/hosts/posix`, `core/workspace/ssh`, forwards, terminals          | L24b AC 7 to 12, 15 to 17, 20, 26, 48, 95. L08 AC 32, 37. L20 AC 34. L22 AC 27.                               |
| H     | Supervisors in `helpers/` and `core/hosts/posix`, `core/hosts/windows` | L24b AC 47, 50, 51, 79, 81. L08 AC 33, 40. L20 AC 41.                                                         |

- **A2.** A device answers only what its scopes and the approval kind allow. The check on the device
  covers the exact approval, once. The push payload has no content of a conversation. An input grant
  ends with the socket, the time limit, the person or the kill switch, whichever comes first.
- **B2.** `SshWorkspace` passes the whole `Workspace` contract suite, with no case left out for SSH.
  A durable command survives a cut and is found again by its id. The exec request is always `/bin/sh
-s`, and everything variable goes over its input. Test it with `bash`, `fish` and `csh` as login
  shells. A forward belongs to a run, a terminal or a person and closes with it.
- **H, second part.** The supervisors end a whole process tree within 15 s of a lost link, with and
  without the helper. The Windows driver has both tiers behind `HostDriver`. Develop it against
  recorded frames, and count it only from `ssh-windows`.

## Wave 3

Start after wave 2 merges. Merge A3, B3, then C1. C1 has two merges: the link first, then dispatch
and mirror.

| Owner | Folder                                                               | Cases                                                                             |
| ----- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| A3    | `packages/relay`, `core/remote/relay`, the PWA in the renderer       | L24 AC 3, 22 to 26, 28, 29, 32 to 35, 38. L28 AC 16. L30 AC 28 to 30, 33.         |
| B3    | `core/hosts/agentless`, host half of `core/runtimes` and `core/code` | L24b AC 21 to 24, 61, 67, 80, 89. L09 AC 48, 81. L20 AC 35. L23 AC 29. L28 AC 20. |
| C1    | `core/hosts/link`, `core/hosts/runs`, `core/host-side/link`          | L24b AC 28, 36, 41 to 44, 72, 78, 88, 94, 98. L06 AC 45. L25 AC 26.               |

- **A3.** The relay sees sizes and times and nothing else. Prove that with canaries in the messages
  and a search in its frames, logs and errors. The one exception is a webhook body, which the
  settings state. Both pools of streams have their limits before a device is known. The PWA is the
  same renderer with the target `pwa`. Its service worker stores the shell and never an answer of
  the Core.
- **B3.** Without a Core on the host, the desktop decides and the host executes. The command runs in
  `bwrap`, or the card says "No sandbox". The egress forward is the only way out of the namespace. A
  sign-in happens in the configuration folder of that host. The bridge uses a Unix socket and falls
  back as L24b §5.31 says.
- **C1.** The mutual challenge comes before any call. Dispatch writes its row before it sends. The
  mirror applies pages in order and in one transaction with its cursor. Rows of a host carry its
  namespace, and a foreign id is refused. Register your reconnect steps by number (R4481).

## Wave 4

Start after wave 3 merges. Merge C2, C3, then C4.

| Owner | Folder                                                                                   | Cases                                                                                                                  |
| ----- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| C2    | `core/hosts/ledger`, `core/hosts/approvals`, `core/host-side/credentials`                | L24b AC 29 to 31, 34, 35, 45, 46, 83, 93, 104, 107. L04 AC 35, 36. L09 AC 41. L15 AC 32. L21 AC 24, 28 to 30, 32.      |
| C3    | `core/hosts/home`, `core/host-side/home`, delegation                                     | L24b AC 32, 33, 55, 70, 71, 87, 90, 92, 105, 106, 111. L06 AC 60, 62. L08 AC 31, 36, 38, 39. L09 AC 64, 75. L25 AC 31. |
| C4    | `core/hosts/vault`, `core/host-side/vault`, `core/host-side/autonomy`: opt-in and firing | L24b AC 40, 62, 64, 65, 68, 82, 112. L03 AC 31, 40. L09 AC 55.                                                         |

- **C2.** A host cannot raise its own caps, and it spends no more than the desktop reserved for the
  root run. A copied approval needs a run of that host and an unused id, and the desktop computes
  who may answer it. An answer is sent until the host confirms it. Credentials go only to an
  accepted run, live in memory and are zeroed after it. "Always allow" on a host never creates a
  rule.
- **C3.** Each `home.*` call names a run, and the handler looks up what that run may do. It never
  trusts an argument for that. A write that waits for a person is stored on the host and replayed
  once. What a host calls is tainted, whatever the host reports. Delegation follows L24b §5.32 in
  both directions, and no worker reserves money twice.
- **C4.** Read R4482 and the new text of L24b §5.33 first. If the coordinator has not approved it,
  build the package without the device path and leave L09 AC 55 open. The vault holds only what an
  installed template names, and an entry serves only the automations in its scope. A failing check
  of the key file locks the vault. Never send a stale refresh token again after a host had it.

## Wave 5

Start after wave 4 merges. Merge D1, E1, then E2. D1 opens the mode `remote-core`, and E2 opens "Run
on its own" (R4460).

| Owner | Folder                                                                           | Cases                                                                               |
| ----- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| D1    | `core/hosts/update`, `core/host-side/computer`, `helpers/desk`, managed runtimes | L24b AC 37 to 39, 52, 53, 56, 84, 108 to 110. L03 AC 33, 41. L23 AC 28, 31, 32, 38. |
| E1    | `core/hosts/installs`, `core/work/hosts`                                         | L24b AC 54, 58, 63, 69, 73 to 75, 85, 86, 91, 102. L10 AC 29. L22 AC 26.            |
| E2    | `core/host-side/autonomy`: limits and boot service. `core/hosts/cleanup`         | L24b AC 57, 59, 60, 76, 77, 99, 101, 103. L02 AC 35. L21 AC 27. L22 AC 25, 32.      |

- **D1.** Follow the table of L24b §5.22 row by row. An update waits until no run is left or the
  person stops them. A different contract major leaves only `system.v1.*`, and a host with a newer
  database keeps its version. A fill on a host shows both origins and sends one value to one field.
  `koda-desk` starts only with its session.
- **E1.** One side fires an automation at any time. A lower generation changes nothing. A pause
  without a link is owed, the screen says so, and the host fires nothing after the next reconcile.
  "Take over now" is the only way to fire before the host confirms, and its dialog says what that
  means. Deferred runs keep their provenance.
- **E2.** Every limit works with the desktop stopped: time, money, the kill switch and the orphan
  timer. Installing the boot service is visible and can be undone. Archive syncs first and deletes
  after it. Abandon revokes at the vendor before it deletes, and shows what stays behind.

## Platform notes

| System  | In `pnpm check` and `pnpm e2e`                   | In a CI job of its own                                          | Only on a real machine                                                  |
| ------- | ------------------------------------------------ | --------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Linux   | `ssh2` server, two Cores, relay, PWA in Chromium | `ssh`: OpenSSH, shells, tmux, `bwrap`, systemd, the real bundle | arm64, Alpine, a real restart, a public relay                           |
| macOS   | The same without `bwrap`, process attributes     | None                                                            | Host in both modes, Seatbelt, login start, `Koda Desk`, Keychain agents |
| Windows | Protocol, port fallback, parser and quoting      | `ssh-windows`: both tiers, helpers, the real bundle             | Windows 10, 11 and older servers, Pageant, logon and S4U                |
| Phones  | A phone profile of Chromium                      | None                                                            | Install, push, biometric check, mobile network                          |

`pnpm test:ssh` needs a running Docker daemon. Do not start one on the shared machine unless the
coordinator says so. Use the in-process server for your work and let the job give the evidence. Put
what a real machine must show in the manual checklist with exact steps. Do not turn it into a
skipped test.

## Evidence

Name each test after its criterion (`L24b AC 11: …`) and count a criterion only at the level that
the breakdown §4.2 names. Where it names two levels, both must pass. Write the failing test first
when you correct shipped code. Drive time with the fake clock on both sides, and never sleep.

Report commands with counts, the revision and link of each CI job, versions of OpenSSH and Windows,
files over 250 lines, departures from the L-doc with the changed text, results of the retests in
§4.5, and what you could not verify.

Limits: one worker for your tests and one heavy command on the machine. Tests that start Chromium,
Electron, Docker or a second Core process take the global lock. Do not push, do not stash and stay
in your worktree.
