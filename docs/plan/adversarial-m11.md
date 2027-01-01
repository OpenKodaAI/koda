# M11 adversarial review

The last review reads the whole product and not only what M11 added, one reader for each trust
boundary, none of whom had written the code. The decision numbers refer to the
[decision log](../spec/logic/RECONCILIATION.md) ("M11: adversarial round 1"). Each
correction began with a failing test, unless the table says otherwise.

## Round 1, 11A: what installs and replaces Koda

No blocker, three majors and one minor.

| ID            | Failure before correction                                                                                                                                                          | Correction and case                                                                                                                            |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 11A-1 · major | The checks of a pull request from a fork cloned the branch of the same name from this repository, so they were green on code that nobody had changed, or failed at the first step. | `dc01c993` · R5714 · [`ci-workflow.test.ts`](../../test/lint/ci-workflow.test.ts)                                                              |
| 11A-2 · major | After an update without a migration, "Go back" offered the version of two updates ago with its data.                                                                               | `c70078d2` · R5710 · [`pre-update.test.ts`](../../src/core/db/pre-update.test.ts)                                                              |
| 11A-3 · major | A Koda from the `deb` that another AppImage had started wrote that program into its login entry.                                                                                   | `81c1ab36` · R5711 · [`electron.test.ts`](../../src/main/login-item/electron.test.ts), [`parts.test.ts`](../../src/main/updates/parts.test.ts) |
| 11A-4 · minor | A person who stayed after "Restart to update" had the new AppImage in place and an error at the next press.                                                                        | `3676d0bd` · R5712 · [`leave.test.ts`](../../src/main/leave.test.ts)                                                                           |

What stays as it is: a version that is ready goes in although its release was stopped afterwards; there
is one feed for each system; the date of a feed is the one of the draft.

## Round 1, 11B: what leaves the computer

No blocker, one major and two minors.

| ID            | Failure before correction                                                                                                                                                                                                                                   | Correction and case                                                                                                                                                                                                                                                      |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 11B-1 · major | An import took over settings of the archive that open a way out: crash reports with the address of a stranger, the relay, the reach, the address of webhooks, the update channel, the folder of the workspace. Nobody was asked, and the report named none. | `001340d0` · R5725, R5726, R5727 · [`import-sanitizer.test.ts`](../../src/core/settings/import-sanitizer.test.ts), [`m11-import-settings.test.ts`](../../src/core/api/compose/m11-import-settings.test.ts), [`builtins.test.ts`](../../src/core/skills/builtins.test.ts) |
| 11B-2 · minor | The diagnostics file kept a key with a quote, a backslash or a line break, when it had been saved after the line was written.                                                                                                                               | `5e00ce00` · R5728 · [`export.test.ts`](../../src/core/diagnostics/export.test.ts), [`redactor.test.ts`](../../src/core/secrets/redactor.test.ts)                                                                                                                        |
| 11B-3 · minor | The mask of the home folder did not know the short name of Windows, nor the forms of Git Bash and WSL.                                                                                                                                                      | `b5ecbb37` · R5729 · [`mask.test.ts`](../../src/core/diagnostics/mask.test.ts)                                                                                                                                                                                           |

The correction of 11B-1 found one more: L02 §5.10 said that an import takes the trust in the scripts of a skill away, and no step
did it (R5727).

What stays as it is: a line of the log keeps the message and the stack of an error, so the diagnostics file can name a folder
outside the home folder, a host or an address. The dialog promises the saved keys and the home folder.

## Round 1, 11C: what an agent may do

Three blockers, two majors and one minor.

| ID              | Failure before correction                                                                                                                             | Correction and case                                                                                                                                                                         |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 11C-1 · blocker | On Windows `Remove-Item ~ -Recurse`, or one with a wildcard, was taken for the name of a small folder and ran in full access without a card.          | `93988ade` · R5700 · [`deletes.test.ts`](../../src/core/guardrails/argv/deletes.test.ts)                                                                                                    |
| 11C-2 · blocker | `search_files` gave the lines of keys and `.env` files, and nothing asked.                                                                            | `b36a6b97` · R5705 · [`guardrails-pipeline.test.ts`](../../src/core/api/compose/guardrails-pipeline.test.ts), [`ssh-workspace.test.ts`](../../src/core/workspace/ssh/ssh-workspace.test.ts) |
| 11C-3 · blocker | A read-only shell line that walks a folder without `-r`, as `rg` and `diff` do, read keys without a card.                                             | `8924826f` · R5703 · [`readonly.test.ts`](../../src/core/guardrails/argv/readonly.test.ts)                                                                                                  |
| 11C-4 · major   | A folder moved to `.github/workflows` or `.cursor` put workflows and instructions in place without the questions that a write of the same files asks. | `d888d764` · R5704 · [`places.test.ts`](../../src/core/guardrails/argv/places.test.ts), [`decision-facts.test.ts`](../../src/core/tools/pipeline/decision-facts.test.ts)                    |
| 11C-5 · major   | An agent that may not publish did so through `corepack`, `python -m` or a short word of npm.                                                          | `af799a11` · R5701 · [`publish.test.ts`](../../src/core/guardrails/argv/publish.test.ts)                                                                                                    |
| 11C-6 · minor   | `kill -9 -1` asked, and its other spellings did not.                                                                                                  | `b06a9051` · R5702 · [`signals.test.ts`](../../src/core/guardrails/argv/signals.test.ts)                                                                                                    |

What stays as it is: on a host a shell line is judged by the places that it names, and one that walks a
folder asks below full access; the content of an archive is not known; `cp .env copy.txt` in the shell
asks nothing in full access.

## Round 1, 11D: the data of the person

No blocker, four majors and two minors.

| ID            | Failure before correction                                                                                                                                                   | Correction and case                                                                                                                                                                                            |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 11D-1 · major | After an update that was cut between two migrations, its hotfix removed the only copy that the version of the person can open, and kept a half-migrated one under its name. | `94f14875` · R5717 · [`pre-update.test.ts`](../../src/core/db/pre-update.test.ts)                                                                                                                              |
| 11D-2 · major | One damaged file of the store made every export an archive that no Koda imports, and the export said that it was done.                                                      | `8714d33a`, `f2be4f53` · R5719 · [`damaged-blob.test.ts`](../../src/core/storage/damaged-blob.test.ts), [`PrivacySection.test.tsx`](../../src/renderer/src/features/settings/sections/PrivacySection.test.tsx) |
| 11D-3 · major | "Delete everything" during an import was cut before its first step by the restart that the import asked for.                                                                | `8714d33a` · R5720 · [`replace.test.ts`](../../src/core/storage/replace.test.ts)                                                                                                                               |
| 11D-4 · minor | An import kept the damaged bytes of a file although the archive had the right ones.                                                                                         | `8714d33a` · R5722 · [`damaged-blob.test.ts`](../../src/core/storage/damaged-blob.test.ts)                                                                                                                     |
| 11D-5 · minor | Every daily backup said that it was made at midnight UTC.                                                                                                                   | `8714d33a` · R5721 · [`daily-backup.test.ts`](../../src/core/storage/daily-backup.test.ts)                                                                                                                     |
| 11D-6 · major | A broken search index was not made again, nobody was told, and every search failed from then on.                                                                            | `c582ebf4`, `8714d33a` · R5718 · [`index-repair.test.ts`](../../src/core/storage/index-repair.test.ts)                                                                                                         |

The correction of 11D-6 found one more: the second check of a process called every index broken that was
written since the first.

What nobody tried: a full disk at each step of a restore, an import and a way back; a wipe on Windows
while a reader thread has the file open.

## Round 1, 11E: the screens

No blocker, three majors and two minors.

| ID            | Failure before correction                                                                                                                                      | Correction and case                                                                                                                                                                                    |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 11E-1 · major | A run that failed left an empty answer. Neither the conversation nor the inbox said why, although L06 and L07 promise a block with the reason.                 | `d312c11f` · R5730 · [`failed.test.ts`](../../src/core/engine/messages/failed.test.ts), [`failed-run.test.tsx`](../../src/renderer/src/features/chat/components/failed-run.test.tsx)                   |
| 11E-2 · major | The note of a change of model read "Switched from {{from}} to {{to}}", in both languages.                                                                      | `17f8e510` · R5731 · [`message-params.test.ts`](../../test/i18n/message-params.test.ts), [`SystemMessage.test.tsx`](../../src/renderer/src/features/chat/components/transcript/SystemMessage.test.tsx) |
| 11E-3 · major | Eight texts of errors of a model vendor showed the names of their variables.                                                                                   | `1533eac1` · R5732 · [`named-text.test.ts`](../../src/renderer/src/app/named-text.test.ts)                                                                                                             |
| 11E-4 · minor | A phone was offered eleven actions of the computer in Privacy & data, with the whole dialog to delete all data, and the dialog said that hosts did not answer. | `387a0360` · R5733 · [`privacy-phone.test.tsx`](../../src/renderer/src/features/settings/sections/privacy-phone.test.tsx)                                                                              |
| 11E-5 · minor | The note of a run that a host made did not say when it ran.                                                                                                    | `a682d679` · R5734 · [`SystemMessage.test.tsx`](../../src/renderer/src/features/chat/components/transcript/SystemMessage.test.tsx)                                                                     |

The auditor also saw that a page that throws ended in the English page of the router with a stack. The pages stand behind a
boundary now (R5735, [`PageFailed.test.tsx`](../../src/renderer/src/app/shell/PageFailed.test.tsx)).

Not read in this round and part of round 2: the code screens, computer use, the gallery, the charts of the reports, the dialogs of
integrations, the task board, the workflow editor, the search palette, the vault dialogs, the pairing and the lock of the phone, and
the order of the focus.

## Round 1, 11F: what the text promises and nobody built

Three majors and eight minors, found by reading each chapter against the tree. 11F ran no test, so each
correction brought its own.

| ID             | Failure before correction                                                                                                                               | Correction and case                                                                                                                                                                                      |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 11F-1 · major  | A Secure Form on a paired phone had its fields, so the secret crossed the link before the Core refused it.                                              | `db5f09b7` · R5676 · [`FormBlock.test.tsx`](../../src/renderer/src/features/chat/components/blocks/form/FormBlock.test.tsx), [`commands.test.ts`](../../src/renderer/src/services/data/commands.test.ts) |
| 11F-2 · major  | A task whose run was in the queue, on hold, paused or interrupted said "Stopped until you answer".                                                      | `78352e20` · R5677 · [`waiting.test.tsx`](../../src/renderer/src/features/tasks/components/waiting.test.tsx), [`m7-task-runs.test.ts`](../../src/core/api/compose/m7-task-runs.test.ts)                  |
| 11F-3 · major  | The limit of a chain of agents showed the word `chain_limit`.                                                                                           | `78352e20` · R5677 · [`waiting.test.tsx`](../../src/renderer/src/features/tasks/components/waiting.test.tsx)                                                                                             |
| 11F-4 · minor  | The mock refused an MCP package without a version, which the Core takes and pins.                                                                       | `b8d0d219` · R5679                                                                                                                                                                                       |
| 11F-5 · minor  | A skipped step had no reason in its details.                                                                                                            | `b8d0d219` · R5679 · [`step.test.ts`](../../src/core/tools/pipeline/step.test.ts)                                                                                                                        |
| 11F-6 · minor  | An export of a conversation asked nothing and did not say what a transcript can hold.                                                                   | `9178866c` · [`ChatLive.test.tsx`](../../src/renderer/src/features/chat/components/ChatLive.test.tsx)                                                                                                    |
| 11F-7 · minor  | The settings did not say that only keys and secrets are encrypted on the disk.                                                                          | `da9e6506` · [`PrivacySection.test.tsx`](../../src/renderer/src/features/settings/sections/PrivacySection.test.tsx)                                                                                      |
| 11F-8 · minor  | L24b named a code for a CLI that is not on a host, and the product gives another one.                                                                   | `b8d0d219` · R5679, text only                                                                                                                                                                            |
| 11F-9 · minor  | Seven events of the catalogue had no writer. One of them was the mention of the person, with a group, a setting and a notification that nothing filled. | `c78c2c22`, `b8d0d219` · R5678 · [`m11-mentions.test.ts`](../../src/core/api/compose/m11-mentions.test.ts), [`mentions.test.ts`](../../src/core/inbox/mentions.test.ts)                                  |
| 11F-10 · minor | Seven codes of the catalogue were raised by nothing.                                                                                                    | `b8d0d219` · R5679 · [`errors.test.ts`](../../src/contracts/errors.test.ts)                                                                                                                              |
| 11F-11 · minor | L11 put the warning about pinned memories that do not fit into the wrong screen.                                                                        | `b8d0d219`, text only                                                                                                                                                                                    |

What the reader did not do: a promise in prose without a key, a code or a number was looked at only in
samples, so the number of such gaps is not known.

## Round 2, R2a: what an agent may do and what leaves

No blocker, two majors and two minors. The corrections of 11B and 11C were attacked again with about
230 command lines and with the archives, and all of them held except where this table says so.

| ID            | Failure before correction                                                                                                                                        | Correction and case                                                                                                                                                |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R2a-1 · major | `edit_file` said whether a guess stands in `.env`, without a card and without a change, so a key could be drawn out letter by letter.                            | `fd5888e2` · R5741 · [`guardrails-pipeline.test.ts`](../../src/core/api/compose/guardrails-pipeline.test.ts)                                                       |
| R2a-2 · major | In full access an agent that may not publish still did it in the shell: `python3 -m twine.__main__`, a push to the main branch or of a tag, a release, a deploy. | `fd5888e2` · R5742 · [`releases.test.ts`](../../src/core/guardrails/argv/releases.test.ts), [`git-refs.test.ts`](../../src/core/guardrails/paths/git-refs.test.ts) |
| R2a-3 · minor | `kill -9 " -1"` ended every process of the person without a card.                                                                                                | `fd5888e2` · R5744 · [`signals.test.ts`](../../src/core/guardrails/argv/signals.test.ts)                                                                           |
| R2a-4 · minor | A line that only reads reached sensitive files below `node_modules` and `.git`.                                                                                  | `fd5888e2` · R5743 · [`readonly.test.ts`](../../src/core/guardrails/argv/readonly.test.ts)                                                                         |

R2a-4 is corrected for wildcards and for readers that follow links. A plain `grep -r` still gives the text
of what is in those two folders, and L09 §5.7.3 says so now.

What the reader did not read: budgets and taint across workers, memory and skills; the kill switch while
a run is on hold, in the queue or being recovered; MCP over stdio on a Windows host; `core/forge/**`; the
transports of Telegram and Discord. Windows and macOS were judged by reading only.

## Round 2, R2b: the data of the person, updates and what runs for long

One blocker, two majors and four minors. The corrections of 11A, 11D and of F1 were read again.

| ID              | Failure before correction                                                                                                                                        | Correction and case                                                                                    |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| R2b-1 · blocker | One answer of a site, `HTTP/1.1 200 O\x01K` or the number `099`, ended the Core with every run in it: of a command over plain HTTP and of a page in the browser. | `1f30a5db` · R5746 · [`pass-reply.test.ts`](../../src/core/egress-proxy/pass-reply.test.ts)            |
| R2b-2 · major   | "Go back" with a damaged backup was told as done, with the request to install the earlier version.                                                               | `1f30a5db` · R5747 · [`go-back.test.ts`](../../src/core/storage/go-back.test.ts)                       |
| R2b-3 · major   | After an update the copy from before it was deleted and an older one stayed, when the clock had been ahead at the update before.                                 | `1f30a5db` · R5748 · [`pre-update.test.ts`](../../src/core/db/pre-update.test.ts)                      |
| R2b-4 · minor   | An export with the files of the agents failed whole when one of them was deleted meanwhile.                                                                      | `1f30a5db` · R5749 · [`export-consistency.test.ts`](../../src/core/storage/export-consistency.test.ts) |
| R2b-5 · minor   | An import kept a damaged file whose damage no check had found yet.                                                                                               | `1f30a5db` · R5750 · [`damaged-blob.test.ts`](../../src/core/storage/damaged-blob.test.ts)             |
| R2b-6 · minor   | A connection that broke after a refused answer of the update server was an uncaught error of main.                                                               | `1f30a5db` · R5751 · [`electron.test.ts`](../../src/main/updates/electron.test.ts)                     |
| R2b-7 · minor   | "Delete everything" failed at its first step on a disk without a free block.                                                                                     | `1f30a5db` · R5752 · [`wipe-full-disk.test.ts`](../../src/core/storage/wipe-full-disk.test.ts)         |

R2b-6 named a second place, `autoUpdater` without a listener after Squirrel has the file. That one is no
defect: the library keeps a listener of its own on it for as long as the app runs.

What held: the listeners of every program, worker, socket and file watcher that the reader reached, the
cut and repeated updates of R5717, the end of a restore on a full disk, and the archive after a file is
left out of it.

What the reader did not read: `core/secrets`, `core/skills`, most of `core/memory`, `core/uploads` and
`core/artifacts`; the seals of a restore; the wake timer, the statement cache and the indexer of F1; and
the listeners of SSH, Windows hosts, MCP, the adapters of the runtimes, the browser, the terminals and
PostgreSQL. A further reader has them.

## Round 2, R2c: the screens

No blocker, one major and two minors. The corrections of 11E were read and attacked again, and none of them broke.

| ID            | Failure before correction                                                                                                                 | Correction and case                                                                                                                                                                               |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R2c-1 · major | A second press of Retry, in the same window, in another one or in the inbox, started a second paid run, and one question had two answers. | `8c4f90a7` · R5760 · [`retry.test.ts`](../../src/core/engine/runs/retry.test.ts), [`MessageToolbar.test.tsx`](../../src/renderer/src/features/chat/components/transcript/MessageToolbar.test.tsx) |
| R2c-2 · minor | The text of a review was lost when the person looked at the files of the pull request.                                                    | `1293d475` · R5761 · [`CommentBox.test.tsx`](../../src/renderer/src/features/code/pulls/CommentBox.test.tsx)                                                                                      |
| R2c-3 · minor | The dialog that deletes a state with tasks did not say that its automations are turned off.                                               | `d18b1155` · R5762 · [`DeleteStateDialog.test.tsx`](../../src/renderer/src/features/tasks/workflow/statuses/DeleteStateDialog.test.tsx)                                                           |

A window that is behind can still press Retry on an answer that is no longer the last one: the conversation goes
back to there and asks again. Only a new field in the contract would close that.

What held: amounts and budgets, the dialogs of the vault, confirmations that wait, the import report, the merge box,
pairing, the lock of the phone and the search palette.

What the reader did not read: the screens of terminals, differences and pipelines beyond their inputs; computer use;
the charts of the reports; the agent editor beyond its day budget; automations; hosts; and the first start. Nothing was
run at 390 px, at 200 % zoom or with the keyboard alone. The browser suite has those.

## Round 2, R2d: what holds when several things happen at once

One blocker, two majors and one minor. A sweep over the timers of the Core, added by the correction, found four more of the first kind.

| ID              | Failure before correction                                                                                                                                                                                                                    | Correction and case                                                                                                                                                                                                 |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R2d-1 · blocker | A Discord heartbeat that came due while its connection closed ended the Core. Four other timers could do the same: the daily prune of what a host sent, the end of a pairing code, the window of a plan, and an MCP server whose stop fails. | `490a3cea`, `20291be0`, `7411c1f5` · R5753 · [`discord-gateway.test.ts`](../../src/core/work/bridges/transports/discord-gateway.test.ts), [`close-timers.test.ts`](../../src/core/api/compose/close-timers.test.ts) |
| R2d-2 · major   | The kill switch, engaged while a release was being signed, said "engaged" and was off a moment later.                                                                                                                                        | `55c579e7` · R5754 · [`kill-switch.test.ts`](../../src/core/guardrails/kill-switch/kill-switch.test.ts)                                                                                                             |
| R2d-3 · major   | Calls that were checked at the same time each got all that was left of a budget.                                                                                                                                                             | `093ac6d4` · R5755 · [`reservations.test.ts`](../../src/core/guardrails/budgets/reservations.test.ts), [`runner-parallel.test.ts`](../../src/core/api/compose/runner-parallel.test.ts)                              |
| R2d-4 · minor   | One answer with a reset time far away stopped the forge of an account for good.                                                                                                                                                              | `a3ccd31f` · R5756 · [`sync.test.ts`](../../src/core/forge/sync.test.ts)                                                                                                                                            |

Turns of a CLI have no estimate before they end, so several at once can still pass a budget together. A bundle for a
host counts what the ledger has, not calls on their way.

What held: the kill switch over runs, role calls, jobs, MCP servers, hosts and bridges; replies whose outcome is unknown; messages that
come twice; the forge tools; the taint of memory; and MCP over stdio on a Windows host, by reading.

What the reader did not read: budgets with real workers and host runs from end to end, taint across delegations,
automations, knowledge and skills, the kill switch in a running browser session, parts of `core/forge`, and WhatsApp,
voice notes and files of the bridges.

## Round 2, R2e: the parts of the Core that nobody had read

One blocker and one major. The correction then searched `src/core` for all work that nobody waits for: 172 places
before, 142 after. The rest cannot reject or catches inside.

| ID              | Failure before correction                                                                                                                                                                      | Correction and case                                                                                                                                                                                                                                                                        |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R2e-1 · blocker | A host that uses the `ssh` of the person asked for its stored password while the vault was locked, and the refusal ended the Core.                                                             | `1f0c6bbf` · R5765 · [`system.test.ts`](../../src/core/hosts/ssh/system/system.test.ts)                                                                                                                                                                                                    |
| R2e-2 · major   | A write that failed in a timer, in practice on a full disk, ended the Core. The forms and questions of an agent, the search index of memory and the start of an MCP server had the same fault. | `d989cbe9`, `df1db5c1`, `54349c35`, `cda8e616`, `8cf9a583`, `542dbdf4` · R5766 to R5769 · [`clock.test.ts`](../../src/core/kernel/clock.test.ts), [`event-consumers.test.ts`](../../src/core/db/event-consumers.test.ts), [`background.test.ts`](../../src/core/kernel/background.test.ts) |

Unlocking the vault also releases the hosts that waited for it. Many of the places of R5769 have no test of their own:
they were read, and the suites around them pass.

What held: MCP over stdio against 35 hostile frames, the channels and pipes of SSH, the bridge of the runtimes, the
parts of the browser that were read, deep links and the image protocol, and the speed work on search and host runs.

What the reader did not read: most of `src/core/computer`, the secrets of macOS, the seals and archives of storage,
uploads, artifacts, skills, most of memory, the PostgreSQL client, the sign-in and frames of MCP, and most of `src/main`.
