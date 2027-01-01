# M10 adversarial review

The handshake was read alone before the packages that build on it: 2 majors and 6 minors, corrected
then. Round 1 read the frozen commit `5cbdbc74` in parts, each by a reader who had not written the
code. The decision numbers refer to the [decision log](../spec/logic/RECONCILIATION.md) ("M10:
adversarial round 1"), and the rules are in [L24](../spec/logic/L24-remote-access.md) and
[L24b](../spec/logic/L24b-remote-hosts-ssh.md). Each correction began with a failing test, unless the
table says otherwise.

## Round 1, 10A: the way in

Three majors and five minors.

| ID            | Failure before correction                                                                                                                        | Correction and case                                                                                                                                                                     |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 10A-1 · major | A paired key was let in through any origin, although whoever served the first one could have read it.                                            | `621877c3` · R5310 · [`devices.test.ts`](../../src/core/remote/devices.test.ts), [`server.test.ts`](../../src/core/remote/server.test.ts)                                               |
| 10A-2 · major | One key opened the room at every relay, so the owner of a relay that was left could attach as this Core at the next one and keep its phones out. | `621877c3` · R5310 · [`server-relay.test.ts`](../../src/core/remote/relay/server-relay.test.ts), [`rooms.test.ts`](../../src/core/remote/rooms.test.ts)                                 |
| 10A-3 · major | A phone started an automation without a yes at the computer: L24 asked for it and L18 did not.                                                   | `a6b051c4` · R5311 · [`m10-parked-calls.test.ts`](../../src/core/api/compose/m10-parked-calls.test.ts), [`m7-routine-runs.test.ts`](../../src/core/api/compose/m7-routine-runs.test.ts) |
| 10A-4 · minor | A relay address with a path was taken, and no phone could pair through it.                                                                       | `621877c3` · R5312 · [`server-relay.test.ts`](../../src/core/remote/relay/server-relay.test.ts)                                                                                         |
| 10A-5 · minor | A clock that was set back held every push for as long.                                                                                           | `621877c3` · R5312 · [`push.test.ts`](../../src/core/remote/push.test.ts)                                                                                                               |
| 10A-6 · minor | A Tailscale Funnel that was turned on later opened the server to the internet, in the mode without limits per address.                           | `621877c3` · R5313 · [`tailscale.test.ts`](../../src/core/remote/tailscale.test.ts), [`server.test.ts`](../../src/core/remote/server.test.ts)                                           |
| 10A-7 · minor | The fourth connection of a phone was refused while three dead ones stayed for up to a minute.                                                    | `621877c3` · R5312 · [`server.test.ts`](../../src/core/remote/server.test.ts)                                                                                                           |
| 10A-8 · minor | The list of what only the owner can show did not name the ways in that need a real provider.                                                     | `621877c3` · [work breakdown](m10-work-breakdown.md) §6, [checklist](../testing/manual-checklist.md)                                                                                    |

What stays as it is: a restored backup compares the id of a passkey and not its public key; a clock
that jumps ahead by more than the lifetime of a device writes `expired` for every device; a paired
device writes two event rows for each reconnect, without a limit of its own.

## Round 1, 10B: hosts without a Core

One major and four minors.

| ID            | Failure before correction                                                                                                                                                                   | Correction and case                                                                                                                                                             |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 10B-1 · major | One odd pattern turned the search program off for the whole connection, and the other ways read only the `.gitignore` of the root, so a search showed files that a folder keeps out of Git. | `cab205d3` · R5314 · [`ssh-workspace.test.ts`](../../src/core/workspace/ssh/ssh-workspace.test.ts) and the [contract of a workspace](../../src/core/workspace/contract-more.ts) |
| 10B-2 · minor | A control byte in an argument or a variable of a terminal arrived changed, or ended its start.                                                                                              | `0c1ef86a` · R5315 · [`supervisor.ssh.ts`](../../src/core/workspace/ssh/supervisor.ssh.ts), against a real server                                                               |
| 10B-3 · minor | A write that a lost link cut left its new file beside the user's own for good.                                                                                                              | `cab205d3` · R5316 · [`drivers.test.ts`](../../src/core/hosts/drivers.test.ts)                                                                                                  |
| 10B-4 · minor | A copy onto a folder with links could change a file outside of it. Nothing calls it that way today.                                                                                         | `cab205d3` · R5317 · the [contract of a workspace](../../src/core/workspace/contract-more.ts)                                                                                   |
| 10B-5 · minor | The credential bridge wrote its answer with `printf` without the check that it is part of the shell. Read, not reproduced.                                                                  | `cab205d3` · R5318 · [`credential-bridge.test.ts`](../../src/core/workspace/ssh/credential-bridge.test.ts)                                                                      |

## Round 1, 10C: the link and the runs of a host with a Core

Four majors and three minors.

| ID            | Failure before correction                                                                                                   | Correction and case                                                                                                                                                   |
| ------------- | --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 10C-1 · major | A host that named the digest of any file of the desktop got it as a file of its own message, and could then read the bytes. | `6be1cfc7` · R5319 · [`m10-mirror-files.test.ts`](../../src/core/api/compose/m10-mirror-files.test.ts), [`mirrored.test.ts`](../../src/core/uploads/mirrored.test.ts) |
| 10C-2 · major | A desktop that did not know a run of its namespace, such as an older copy of it, had the host delete that conversation.     | `1317bb54` · R5320 · [`m10-mirror-lost.test.ts`](../../src/core/api/compose/m10-mirror-lost.test.ts)                                                                  |
| 10C-3 · major | A rewind whose answer was lost left the desktop with the old session, and the next message cut the conversation.            | `1317bb54` · R5321 · [`m10-mirror-lost.test.ts`](../../src/core/api/compose/m10-mirror-lost.test.ts), [`lost.test.ts`](../../src/core/engine/mirror/lost.test.ts)     |
| 10C-4 · major | A run that was on its way when the kill switch was engaged failed, and nobody could go on with it.                          | `1317bb54` · R5322 · [`m10-mirror-lost.test.ts`](../../src/core/api/compose/m10-mirror-lost.test.ts)                                                                  |
| 10C-5 · minor | A word to a run arrived twice when its first answer was lost.                                                               | `1317bb54` · R5323 · [`m10-mirror-lost.test.ts`](../../src/core/api/compose/m10-mirror-lost.test.ts), [`lost.test.ts`](../../src/core/engine/mirror/lost.test.ts)     |
| 10C-6 · minor | A host could say that a phone of the desktop had answered a question.                                                       | `1317bb54` · R5324 · [`m10-mirror-approvals.test.ts`](../../src/core/api/compose/m10-mirror-approvals.test.ts)                                                        |
| 10C-7 · minor | A bundle that was made while the link went away had no screen for good.                                                     | `1317bb54` · R5325 · [`m10-computer-desk.test.ts`](../../src/core/api/compose/m10-computer-desk.test.ts)                                                              |

What stays as it is: a host that crashes between a rewind and its note of the answer ends in a cut
conversation, and the last word without an answer is remembered only until the desktop closes. A
second reader (10F) looks at what this one did not reach: values that a person fills in on a host, the
challenge of the link, workers across it, agent programs and MCP servers of a host, the update of its
Core with runs at work, and the secrets in a bundle.

## Round 1, 10D: hosts that work alone

Two blockers, two majors and three minors.

| ID              | Failure before correction                                                                                                      | Correction and case                                                                                                           |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| 10D-1 · blocker | The kill switch that a paired device had engaged on a host was released by the desktop, which had never engaged it.            | `dc71c154`, `3bedbf60` · R5430, R5431 · [`m10-kill-own.test.ts`](../../src/core/api/compose/m10-kill-own.test.ts)             |
| 10D-2 · blocker | After another computer had taken the address of a host, Koda started, sent and removed things there as if it were the old one. | `30ce59e3` · R5432 · [`m10-host-moved.test.ts`](../../src/core/api/compose/m10-host-moved.test.ts)                            |
| 10D-3 · major   | A host heard its share of the whole limit, whatever this desktop had already spent, so both together passed it.                | `d34d38b8` · R5436, R5437 · [`m10-limits-shared.test.ts`](../../src/core/api/compose/m10-limits-shared.test.ts)               |
| 10D-4 · major   | A host that refused an install each time was asked up to 200 times in one pass.                                                | `5a811151` · R5435 · [`m10-installs-refused.test.ts`](../../src/core/api/compose/m10-installs-refused.test.ts)                |
| 10D-5 · minor   | A removal that stopped on a host did not say where or why.                                                                     | `30ce59e3` · R5433 · [`HostAutonomy.test.tsx`](../../src/renderer/src/features/settings/sections/hosts/HostAutonomy.test.tsx) |
| 10D-6 · minor   | A wrong clock of a host for a moment could end its lease and its credentials for good.                                         | `034370c7` · R5438 · [`time.test.ts`](../../src/core/host-side/autonomy/time.test.ts)                                         |
| 10D-7 · minor   | What an administrator had set up for Koda on a host stayed there without a word.                                               | `30ce59e3` · R5434 · [`m10-boot.test.ts`](../../src/core/api/compose/m10-boot.test.ts)                                        |

What stays as it is: the switch of a host itself is only known in memory, so after a restart of the
desktop it is unknown until the next connection; a host without a Core is not checked for its place;
a limit that is lowered while a host is away can still be passed by what that host already holds; a
wrong clock that stays for ten minutes counts as right; a host with an older contract than this
desktop was not tried.

## Round 1, 10E: the screens

Five majors and two minors.

| ID            | Failure before correction                                                                                                                                        | Correction and case                                                                                                                                                                                                        |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 10E-1 · major | A changed or a revoked key of a host was shown as a first connection, with "Trust and connect" as the main button.                                               | `7b1d8006`, `af6a8d7f` · R5561, R5562 · [`HostQuestions.test.tsx`](../../src/renderer/src/features/settings/sections/HostQuestions.test.tsx), [`known-hosts.test.ts`](../../src/core/hosts/ssh-config/known-hosts.test.ts) |
| 10E-2 · major | A question of a host on the way had the name of the host behind it, so a person could give it the password of the other one.                                     | `af6a8d7f` · R5564 · [`HostQuestions.test.tsx`](../../src/renderer/src/features/settings/sections/HostQuestions.test.tsx)                                                                                                  |
| 10E-3 · major | The key of a host on the way was asked about at the host behind it, where no answer helped, and one from the SSH file had no place at all. Read, not reproduced. | `7b1d8006`, `af6a8d7f` · R5563, R5564 · [`HostQuestions.test.tsx`](../../src/renderer/src/features/settings/sections/HostQuestions.test.tsx)                                                                               |
| 10E-4 · major | "Connect" in a conversation showed no question of the host and span until the form ended.                                                                        | `af6a8d7f`, `aba58896` · R5565 · [`HostConversation.test.tsx`](../../src/renderer/src/features/chat/components/HostConversation.test.tsx), [`hosts.spec.ts`](../../e2e/hosts.spec.ts)                                      |
| 10E-5 · major | A phone whose command was refused read "Saved on this device only.", although nothing was saved.                                                                 | `4a34fe8d` · R5566, R5567 · [`refused-on-phone.test.ts`](../../src/renderer/src/app/refused-on-phone.test.ts)                                                                                                              |
| 10E-6 · minor | The lock of a phone was hidden from a screen reader and got no focus while a dialog was open.                                                                    | `cb013ab9` · R5571 · [`LockScreen.test.tsx`](../../src/renderer/src/features/phone/components/LockScreen.test.tsx)                                                                                                         |
| 10E-7 · minor | The dialog that installs an automation on a host promised "until you change it" before the Core had answered.                                                    | `464e45da` · R5572 · [`Hosts.test.tsx`](../../src/renderer/src/features/automations/Hosts.test.tsx)                                                                                                                        |

While correcting, the choice "Connect with" on Windows was found to vanish under the keyboard (R5573),
and the inbox led to a page without the question (R5568).

What stays as it is: until a phone has read what it may do once, it shows the composer and the Core
refuses the message; the words for a refusal do not say which access is missing; the lock was tested
without a real phone and without a screen reader.

## Round 1, 10F: what a host asks of this desktop

The second reader of the link. Two majors and two minors.

| ID            | Failure before correction                                                                                                         | Correction and case                                                                                           |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| 10F-1 · major | A yes to the card of a host's call still ran it after its run had been stopped, and the card stayed.                              | `68737348` · R5330, R5331 · [`m10-home-stopped.test.ts`](../../src/core/api/compose/m10-home-stopped.test.ts) |
| 10F-2 · major | A host that went on with a stopped run got everything from this desktop as before.                                                | `68737348` · R5332, R5333 · [`m10-home-stopped.test.ts`](../../src/core/api/compose/m10-home-stopped.test.ts) |
| 10F-3 · minor | A message that was sent while a host still went back to an earlier one failed.                                                    | `7ce5a172` · R5334 · [`m10-mirror-rewinds.test.ts`](../../src/core/api/compose/m10-mirror-rewinds.test.ts)    |
| 10F-4 · minor | A word to a run could go into the queue a second time while its log was half read. Shown in the engine, not with two whole Cores. | `93e1cd31` · R5335 · [`lost.test.ts`](../../src/core/engine/mirror/lost.test.ts)                              |

What stays as it is: a call that had begun is not taken back; the card "Did this happen?" still comes
after the kill switch, a timeout or a restart of the host; a host that never confirms a stop keeps its
own deferred writes waiting.

## Round 1, 10G: hosts without a Core, the second reader

One blocker, two majors and one minor.

| ID              | Failure before correction                                                                                                                                                                                             | Correction and case                                                                                                                                                                            |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 10G-3 · blocker | A command in the sandbox could read a denied file: after an earlier command had renamed a folder above it, through a second name of the file, or through a link in the way. The last two worked on this computer too. | `2a26935a`, `e4156c68` · R5345, R5346 · [`denied.test.ts`](../../src/core/hosts/agentless/denied.test.ts), [`denied.posix.test.ts`](../../src/core/sandbox/denied.posix.test.ts)               |
| 10G-1 · major   | A disconnect or an edit while a connection was being made was forgotten: the host came back, or an old connection stayed that nothing could close.                                                                    | `70ad0777` · R5347 · [`manager-prepare.test.ts`](../../src/core/hosts/ssh/manager-prepare.test.ts), [`last.test.ts`](../../src/core/hosts/link/last.test.ts)                                   |
| 10G-2 · major   | After an edit of the address, the denied folders, the sandbox and the numbers of the old place were used for the new one.                                                                                             | `b275cd75` · R5348 to R5350, R5352 · [`service.test.ts`](../../src/core/hosts/registry/service.test.ts), [`m10-host-place.test.ts`](../../src/core/api/compose/m10-host-place.test.ts)         |
| 10G-4 · minor   | On Windows an argument with `!` or `^` arrived changed in a batch file. It was found that a quote could also start a command, here and in the servers of this computer.                                               | `89dea17f`, `f7ffd7c3`, `0057d608` · R5351, R5353 · [`batch-line.test.ts`](../../src/core/hosts/windows/batch-line.test.ts), [`platforms.test.ts`](../../src/core/processes/platforms.test.ts) |

What stays as it is: a program outside of the sandbox that replaces a denied file during a command
shows its new content to that command; other names are not looked for in folders that are only
readable; after a crash of the Core in the middle of a command, links that it had put aside on this
computer are not put back; the rules for macOS were read and never ran.

## Round 2

Three readers read the frozen commit `9bc3ffce`, which held every correction of round 1: R2a the hosts
that work alone and what a host asks of this desktop, R2b the machine under a host, R2c the screens.
One blocker, two majors and eight minors.

| ID              | Failure before correction                                                                                                                                                      | Correction and case                                                                                                                                                                                                                            |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R2a-1 · major   | A yes at the desktop made the call of a host whose own kill switch was on, or sent it a value of the vault.                                                                    | `ae3b24f2` · R5445 · [`m10-kill-own.test.ts`](../../src/core/api/compose/m10-kill-own.test.ts)                                                                                                                                                 |
| R2a-2 · minor   | A Windows profile that was closed or missing counted as another machine, and the person was offered to run the automations here as well.                                       | `1e7a8ff1` · R5446 · [`installer.test.ts`](../../src/core/hosts/install/windows/installer.test.ts)                                                                                                                                             |
| R2b-1 · blocker | While one command kept a denied link away, a second one read the file that the link had led to. The sandbox of this computer had the same hole for a moment after each repair. | `813cfec2` · R5440 · [`m10-host-ground.test.ts`](../../src/core/api/compose/m10-host-ground.test.ts), [`denied.test.ts`](../../src/core/hosts/agentless/denied.test.ts), [`denied.posix.test.ts`](../../src/core/sandbox/denied.posix.test.ts) |
| R2b-2 · minor   | A stop on Windows ended whoever had the number of a command that had ended in the meantime.                                                                                    | `118104b7` · R5441 · [`kill.test.ts`](../../src/core/hosts/windows/kill.test.ts)                                                                                                                                                               |
| R2b-3 · minor   | A command could work out the word that marks what Koda's own script says, and say that it had ended with 0.                                                                    | `dacf49ab` · R5442 · [`mark.test.ts`](../../src/core/hosts/mark.test.ts)                                                                                                                                                                       |
| R2b-4 · minor   | A lost connection left the task that starts a command on Windows.                                                                                                              | `6bac6df1` · R5443 · [`tasks.test.ts`](../../src/core/hosts/windows/tasks.test.ts), [`plain-user.ssh-win.ts`](../../src/core/hosts/windows/plain-user.ssh-win.ts)                                                                              |
| R2c-1 · major   | The dialog of a host wrote back every field it had read once, so a save undid what another window had changed. Seven other forms did the same.                                 | `55f69e87`, `93373f48` · R5447, R5448 · [`HostEdit.test.tsx`](../../src/renderer/src/features/settings/sections/HostEdit.test.tsx), [`edits.test.ts`](../../src/renderer/src/shared/lib/edits.test.ts)                                         |
| R2c-2 · minor   | The fingerprint in the dialog changed in place, and the yes counted for the new one.                                                                                           | `5f7b88af` · R5429 · [`HostKeySwap.test.tsx`](../../src/renderer/src/features/settings/sections/HostKeySwap.test.tsx)                                                                                                                          |
| R2c-3 · minor   | A phone linked a port of the computer to its own `127.0.0.1`.                                                                                                                  | `bd0899ea` · R5428 · [`HostsOnPhone.test.tsx`](../../src/renderer/src/features/settings/sections/HostsOnPhone.test.tsx)                                                                                                                        |
| R2c-4 · minor   | A phone forgot its key although the computer had refused to forget the phone.                                                                                                  | `6a8499c3` · R5427 · [`session.test.ts`](../../src/renderer/src/services/phone/session.test.ts), [`direct.spec.ts`](../../e2e/pwa/direct.spec.ts)                                                                                              |
| R2c-5 · minor   | The card of a host left out whose question it was when a row had the same words.                                                                                               | `693ef279` · R5449 · [`approval-block.test.ts`](../../src/renderer/src/features/chat/lib/approval-block.test.ts)                                                                                                                               |

What stays as it is: a place that a denied link once led to stays closed until its entry is taken off
the list and added again. The sandbox of this computer keeps those notes in memory, so a crash of the
Core while a command has a link away loses that link. Two saves within the time of one command still
overwrite each other, because `hosts.update` carries no version.

## Round 3

The last round only looked at what was corrected in the round before, and at the blockers of round 1. One
reader read the frozen commit `24c8dc84`. The corrections of 10D-2, 10G-3, R2b-1, R5413, R5414 and R5416
held. Two blockers were found beside them. The coordinator corrected both and ran the proofs of the
reader, which failed before and pass now.

| ID             | Failure before correction                                                                                                                                               | Correction and case                                                                                                                                                |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R3-1 · blocker | A release of the desktop whose answer was lost, or that was owed to a host that was away, lifted the kill switch that a paired device had engaged on the host after it. | `ad0f0f10` · R5616 · [`m10-kill-own.test.ts`](../../src/core/api/compose/m10-kill-own.test.ts), [`service.test.ts`](../../src/core/host-side/link/service.test.ts) |
| R3-2 · blocker | On an agentless Linux host a denied file that a person made while a command ran was moved to a name that every later command could read.                                | `ef390192` · R5617 · [`denied.test.ts`](../../src/core/hosts/agentless/denied.test.ts)                                                                             |

Three small points were corrected with them (`f1d5f8a2`): the time of birth of a file that rounds up to
the next millisecond, a closed `~/.koda/n` that counted as another machine, and an error of a read that
nobody caught.

What stays as it is:

- After a removal of a host that began and did not end, its place is not asked again while Koda runs.
  Another account on the same machine, with the same key and namespace, passes that check.
- An answer about the place that is none of the known ones lets the connection go on. The next step then
  names the trouble.
- An account whose hard limit for a file is below 8 MiB ends the output of a command there and reports a
  full disk. A shell that takes `ulimit -f` without keeping it has no limit.
- On Linux, a denied path below a folder that is not there yet, and whose name is not hidden, can appear
  while a command runs. That command can read it, and the next one cannot.
- The local sandbox, the work a host asks for here and the parts of a host other than its first answer
  were not read again in this round.

## The jobs of other systems

The hosted runs with macOS, Ubuntu 26.04 and Windows found twenty-one more, corrected with the same
rule.
The job `ssh-windows` signs in as a user who is no administrator, and most of the later ones come from
that.

| ID    | Failure before correction                                                                                                       | Correction and case                                                                                          |
| ----- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| R5354 | A terminal on a host whose `sh` is bash or busybox lost control bytes of its command, and could keep them in a history.         | `5be06515` · [`driver-live.test.ts`](../../src/core/hosts/posix/driver-live.test.ts)                         |
| R5355 | The errors of a sandboxed command ended with a line about a killed job where `sh` is bash.                                      | `5be06515` · [`launch.test.ts`](../../src/core/hosts/agentless/launch.test.ts), on macOS                     |
| R5356 | On a disk without letter case, a worktree on a host was refused once an agent had a folder there.                               | `5be06515` · [`worktrees.test.ts`](../../src/core/code/projects/worktrees.test.ts)                           |
| R5357 | A browser whose process never looked ended kept its slot, and the stop of a person, waiting for ever.                           | `5be06515` · [`process.chromium.test.ts`](../../src/core/computer/browser/process.chromium.test.ts)          |
| R5358 | One file transfer in 256 over the ssh program of the user failed: the library could not read back its own key.                  | `d8c1afa6` · [`system.test.ts`](../../src/core/hosts/ssh/system/system.test.ts)                              |
| R5439 | A command on a macOS host whose output was long took more than a minute for 8 MiB.                                              | `a28bf66d` · [`job-scripts.test.ts`](../../src/core/hosts/posix/job-scripts.test.ts)                         |
| R5558 | A terminal of the portable program on Ubuntu 26.04 said that the host had no `script`.                                          | `ab334740` · [`portable-pty.test.ts`](../../test/host-bundle/portable-pty.test.ts)                           |
| R5560 | A question about files that a Windows host never answered made the work wait for ever.                                          | `767fbe31` · [`ask.test.ts`](../../src/core/hosts/windows/ask.test.ts)                                       |
| R5575 | A script on a real Windows host heard only its first question.                                                                  | `551a6dd4` · [`driver.ssh-win.ts`](../../src/core/hosts/windows/driver.ssh-win.ts)                           |
| R5576 | Nothing ended a process tree on Windows for a user without rights.                                                              | `d89c2956` · [`driver.ssh-win.ts`](../../src/core/hosts/windows/driver.ssh-win.ts)                           |
| R5577 | The background jobs of a shell on macOS lived on after the link.                                                                | `6e436462` · [`koda-hook-supervise.test.ts`](../../test/helpers/koda-hook-supervise.test.ts)                 |
| R5578 | For the same user the numbers and ports of the host were unknown, and Koda could not be taken off it.                           | `9f22c158` · [`plain-user.ssh-win.ts`](../../src/core/hosts/windows/plain-user.ssh-win.ts)                   |
| R5579 | Every code of a program but 0 came back as 1, so a project without a remote could not be added.                                 | `9f22c158` · [`driver.test.ts`](../../src/core/hosts/windows/driver.test.ts)                                 |
| R5413 | A command on a host with macOS or Ubuntu 26.04 said nothing while it went on, only at its end.                                  | `d51dc365`, `6026fc0f`, `0a5d0fb9` · [`job-scripts.test.ts`](../../src/core/hosts/posix/job-scripts.test.ts) |
| R5414 | When the last run of a removed automation ended between two answers of the host, the install stayed listed until the next link. | `e07c0f00` · [`m10-autonomy-told.test.ts`](../../src/core/api/compose/m10-autonomy-told.test.ts)             |
| R5415 | The portable program had no terminal on macOS: the `script` there refuses the socket that Node gives it.                        | `31e2319e`, `0c958ea6` · [`portable-pty.test.ts`](../../test/host-bundle/portable-pty.test.ts)               |
| R5416 | An ordinary file of Windows could have the identity of an instruction file that was made just before it, and stayed closed.     | `8b425bd7` · [`file-numbers.test.ts`](../../src/core/sandbox/file-numbers.test.ts)                           |
| R5559 | The package for a Mac did not start its helpers: the signature of the app had changed programs whose hash was already pinned.   | `476a58c7` · [`config.test.ts`](../../test/vite/package/config.test.ts) and the job `package-smoke`          |
| R5619 | The package for Linux x64 had no terminal on Ubuntu 24.04, because it took a module that a job on 26.04 had compiled.           | `32d330c2` · the job `package-smoke`                                                                         |
| R5620 | The first project on a new Windows host was refused, because the host counted as Linux until its first connection.              | `f9700482` · [`host-membership.test.ts`](../../src/core/code/projects/host-membership.test.ts)               |
| R5629 | Two helpers of Git on a host with Ubuntu 26.04 could both have the turn, and Git then waited for ever.                          | `f175d747` · [`credential-bridge.test.ts`](../../src/core/workspace/ssh/credential-bridge.test.ts)           |
