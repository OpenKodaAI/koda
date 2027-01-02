# Release verification on real machines

Start a run for each release candidate. Record the commit, version, signing track, OS and device,
tester, date and a link to a redacted log or screenshot for each platform. A blank evidence cell
means **not verified**. Never attach credentials, account details, prompts, transcripts or vault
contents. Use disposable workspaces and test accounts. A blocking item needs evidence before
release. For an unverified label-only item, keep the affected feature labelled on that platform.

The item numbers below follow [L28 §9](../spec/logic/L28-testing-quality.md#9-manual-checklist-docstestingmanual-checklistmd).
They are checklist numbers, distinct from implementation milestones. Only the second column
assigns a real-machine exception to a criterion. A mapped test may also have an automated part.

| Item | Criteria  | Class      | Platforms                                        | Steps and expected outcome                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---- | --------- | ---------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| M1   | —         | Blocking   | macOS, Windows, Linux GNOME and KDE              | Set up and unlock a test vault, restart, then verify a stored reference through Keychain, DPAPI, libsecret or KWallet. On macOS allow a tool for an agent and restart: the permission is still there. After an update of an unsigned build Koda asks to confirm the permissions once. Select a plaintext backend and confirm Koda refuses it.                                                                                                                                                                                  |
| M2   | —         | Blocking   | macOS to Windows, unsigned to signed macOS       | Restore a test vault backup on a new machine or signing identity. Use the recovery passphrase locally. References work and values remain masked.                                                                                                                                                                                                                                                                                                                                                                               |
| M3   | L29 AC 24 | Blocking   | macOS, Windows, Ubuntu 24.04                     | Launch unsigned artifacts from a clean download. Verify the documented Gatekeeper, quarantine and SmartScreen steps. Run the AppImage and deb with the stock AppArmor policy. Repeat with signed builds and verify notarisation, stapling and OS trust.                                                                                                                                                                                                                                                                        |
| M4   | L29 AC 24 | Blocking   | macOS, Windows, Linux AppImage                   | Offer a newer signed build. Notify mode opens the download page. Install mode honours active runs and installs on quit. A modified AppImage fails minisign verification.                                                                                                                                                                                                                                                                                                                                                       |
| M5   | —         | Blocking   | All                                              | Enable launch at login and sign in again. Check hidden start and tray presence. The picture is sharp on a light and a dark bar, and its menu opens Koda, pauses every agent and quits. Close the last window with an automation on and read the notification. Then disable the login item in OS settings and check Koda's state. On macOS repeat with SMAppService and the unsigned LaunchAgent.                                                                                                                               |
| M6   | —         | Label only | All                                              | Trigger an inbox item, follow its notification, then trigger it during the quiet window. Check the badge, correct deep link and suppression.                                                                                                                                                                                                                                                                                                                                                                                   |
| M7   | L23 AC 22 | Label only | macOS                                            | Grant Screen Recording and Accessibility and relaunch. Verify Retina coordinates, mouse takeover, the stop shortcut while Core is busy, an indicator excluded from capture and a non-activating approval panel. Update an unsigned build and verify stale permission recovery.                                                                                                                                                                                                                                                 |
| M8   | L23 AC 22 | Label only | Windows                                          | Set 150% scaling. Verify pointer placement, refusal of elevated windows and protection of Koda's own window.                                                                                                                                                                                                                                                                                                                                                                                                                   |
| M9   | L23 AC 22 | Label only | Linux                                            | Exercise Wayland portals on GNOME and KDE, including restore and indicator. Test explicit input opt-in where RemoteDesktop is absent. On X11 verify the visible capture indicator.                                                                                                                                                                                                                                                                                                                                             |
| M10  | —         | Blocking   | All                                              | Download the browser from the packaged app. Open a test page with the managed browser and each installed Chrome and Edge channel.                                                                                                                                                                                                                                                                                                                                                                                              |
| M11  | —         | Blocking   | Windows                                          | Open and close a ConPTY terminal and a test command file. Check junction scope, listener detection and the unsandboxed indicator.                                                                                                                                                                                                                                                                                                                                                                                              |
| M12  | —         | Automated  | macOS                                            | Retained for historical numbering. Check the macOS CI sandbox report and active Seatbelt test results.                                                                                                                                                                                                                                                                                                                                                                                                                         |
| M13  | —         | Label only | iOS and Android                                  | Pair over Tailscale with its certificate. Verify PWA install and push, self-signed fingerprint confirmation, and the recovery path after iOS evicts browser data. Turn Tailscale Funnel on for the same name: the phone and a browser outside of the tailnet get 403, and Settings names Funnel as the reason after the next change of the network. Pair once over `lan` with the `.local` name and once through a tunnel that names its client in a header.                                                                   |
| M14  | —         | Label only | iOS or Android                                   | Pair a cellular device through a self-hosted relay. Reconnect after a link drop and confirm the desktop sees the same device.                                                                                                                                                                                                                                                                                                                                                                                                  |
| M15  | —         | Label only | Linux, macOS, Windows                            | Verify macOS process groups and listener detection, macOS and Windows credential agents, Pageant, jump hosts, reboot recovery and the system OpenSSH option. Install on Linux arm64, Alpine, Windows 11 and Windows Server, including Windows arm64. Check both host modes and Windows boot tasks. On a macOS host let an agent run `git status`, `npm install` in a project and `curl` to an allowed and to another name: the first two work, the last one is refused by the proxy, and `curl --noproxy '*'` reaches nothing. |
| M16  | —         | Label only | macOS and Linux clients, Windows where supported | Run the eight [per-version CLI checks](../spec/logic/L05-agent-runtimes.md#101-manual-checklist-per-pinned-cli-version-before-each-release-that-changes-runtimesjson) for each supported official CLI and one ACP agent. Record version and OS for each check.                                                                                                                                                                                                                                                                 |
| M17  | —         | Blocking   | Any                                              | Use the secure credential form for each supported provider with an authorised test key. Verify a streamed chat, approval and tool result, recorded usage, cancellation and the canary scan. Keep real calls opt-in. Enter no credentials into chat or the evidence log.                                                                                                                                                                                                                                                        |
| M18  | —         | Blocking   | macOS and Windows                                | Attach the reference-machine performance run and document remediation or the measured reason for each missed timing budget.                                                                                                                                                                                                                                                                                                                                                                                                    |
| M19  | —         | Blocking   | macOS and Windows                                | Navigate onboarding, chat and approval controls with VoiceOver and NVDA. Check focus, labels and announcements when requests arrive and expire.                                                                                                                                                                                                                                                                                                                                                                                |
| M20  | —         | Blocking   | Any                                              | Export diagnostics to a temporary folder with and without dumps. Inspect the archive for masked paths and the expected files. Confirm no transfer occurs.                                                                                                                                                                                                                                                                                                                                                                      |
| M21  | L09 AC 40 | Blocking   | Ubuntu 24.04                                     | With the stock user namespace restrictions, check that the first confined execution explains the unavailable sandbox and refuses to run. Follow the documented remediation on a test host, then confirm active confinement. Check the nested-namespace refusal too.                                                                                                                                                                                                                                                            |
| M22  | —         | Label only | Any                                              | Point a test installation at disposable GlitchTip and Sentry receivers in turn. Confirm zero uploads by default, one allow-listed envelope per test crash after opt-in, and silence again after opting out.                                                                                                                                                                                                                                                                                                                    |
| M23  | —         | Label only | Linux, macOS and Windows hosts                   | With the desktop offline, reboot a configured test host. Verify its installed schedule and subsequent sync. Include Linux lingering on and off, macOS login and Windows logon and S4U.                                                                                                                                                                                                                                                                                                                                         |
| M24  | —         | Label only | macOS and Windows hosts, headless browser        | Verify the permissions of Koda Desk on macOS, a Windows session with a person, the sign, the stop from both sides and live browser takeover. Follow "Desktop use on a host" below.                                                                                                                                                                                                                                                                                                                                             |
| M25  | —         | Label only | All                                              | With approved test accounts, connect each native service in L28 §9, perform one reversible read and write, and disconnect. Verify revocation and link the vendor evidence in the verification log.                                                                                                                                                                                                                                                                                                                             |

## Integration checks with authorized accounts

For M25, retain the [public probe report](../research/integrations/verification.md)
separately from each authenticated result. Start with GitHub, GitLab, Linear, Notion,
Sentry and Hugging Face. Record the build, platform, service, account type and chosen
method. Omit account names, URLs containing private identifiers and every credential.
Use a disposable resource for the reversible operation. Disconnect one of two accounts. Confirm that the other account still works for
an authorized agent and that an agent without access remains blocked. Check
the vendor's active grants, including a refresh in progress, and record whether
manual revocation was necessary. Keep scopes that were unavailable visibly untested.

The sign-ins that changed on 2 January 2027 come first, because nobody has used them with an account:
Trello, Hugging Face, Supabase, Intercom in the EU and one Datadog site outside US1. Then follow the
steps of the dialog to an app of one's own at Google, Slack, HubSpot, Microsoft and PagerDuty. Note every
button that has another name than the step, in both languages. The
[review](../research/integrations/sign-in-review.md) says what each vendor publishes. A registered app of
the project is tested as its [guide](../research/integrations/client-registration.md) says.

For a project OAuth client, verify domain control, registration and the exact published
callbacks before testing it with an issuer. Record the public document revision and the
successful method. A dynamic registration cannot certify a project metadata client.
Run the public check again on the release candidate. Record any drift, the reviewed
method indexes and the selected release catalogue separately from scheduled job history.

### Browser sign-in of the integrations

The [table of 2 January 2027](../research/integrations/browser-sign-in.md) comes from public metadata
and documentation. Nobody signed in to a vendor for it. For each row, on macOS and on Windows:

- Connect an account. Approve in the browser, then click beside the dialog of Koda. The dialog stays,
  and the account becomes connected. Ask an agent for one read.
- Leave Koda open for longer than the life of the token, or wake the computer without a network. The
  account is still connected, and the next read works.
- Refuse in the browser. The dialog says that access was not allowed.
- Gmail, Calendar, Drive and YouTube: switch one API off in the Google project. The account is there
  with a warning that names the cause, and "Check connection" connects it when the API is on.
- Microsoft: a work account and a personal one. An agent can read mail after the sign-in, and still
  after an hour.
- Datadog: a site outside US1. Supabase: the registration with a secret. Slack and HubSpot: an app of
  your own, with its secret.
- GitHub CLI on macOS: start Koda from the Dock with `gh` from Homebrew. The dialog offers it.

Write down the vendor, the platform, the step and the code when one fails.

## The inbox

These steps extend M6 on a data folder with real use (ADR 0213).

- **M6, after the update.** Open the inbox on a computer that had answered requests under "Earlier".
  None is left. A request that still waits says what the agent wants, with its folder.
- **M6, a request.** Let an agent of each signed-in CLI ask for a command, a file change and a tool of an
  MCP server while Koda is in the background. The notification, the tray, the inbox and the phone say the
  same, and none shows a name such as `commandExecution`. Answer on the phone: the row, the notification
  and the number on the icon go.
- **M6, on screen.** Keep the conversation open in the focused window while the agent asks: no row and no
  notification. Switch to another application: the row is there.
  Open every page of a connect dialog from Koda while signed in at that service, and compare it with the
  text of its step and with [the sources](../research/integrations/setup-pages.md): the filled-in
  values, the names of the buttons, and the redirect addresses. Nobody has done that yet. On macOS and
  on Windows, copy the token there, come back and confirm that Koda connects without a press, and that
  a text copied before the page was opened is not taken. Start the app from the Finder once and confirm
  that it finds `gh` and `glab` of Homebrew.

**Cards of services (L08 §9.4).** The tables were written from the documentation of the vendors, and
nobody has compared them with a real answer. For each connected service let an agent run its most
common read, and compare the card with the page of the service: title, people, times in your time
zone, state, picture and link. Press every button once on a disposable item and look at the service.
Magnific, Higgsfield and vidIQ do not document the form of their answers, and the names of the tools
of Higgsfield come from a third party: compare `tools/list` with the catalogue first. Their tools use
paid credits.

**Microsoft.** Sign in with a work account and with a personal one. Confirm that the sign-in ends, that
Microsoft asks only for the permissions that are on in Koda, and that a second account can be added.
Read a mail with a file, answer it, accept an invitation, share a file, and answer a chat of Teams with
the work account.

**Blender.** Install the add-on with the line of the connect dialog and start its server in Blender.
Confirm that the scene is read, that a script runs only after its permission is on, and that the
package sends nothing to the internet while it runs.

## Code, terminals and installed CLIs

Use the release build and disposable projects. Record the commit, OS, Git
version, object format, CLI and installation source. Keep account identifiers,
disk paths and terminal contents out of shared evidence.

- **M11.** On Windows, open a ConPTY session in the selected checkout. Resize,
  type, reload the renderer, type again and confirm that the same process
  receives both lines once. Open a listener in that session and compare the
  owning process with the ports panel. Dismiss the close prompt once, then
  confirm it and check that both the session and the listener end. Record any
  platform limitation separately from the CI process test.
- **M16.** Run [L05 §10.1](../spec/logic/L05-agent-runtimes.md#101-manual-checklist-per-pinned-cli-version-before-each-release-that-changes-runtimesjson)
  for each installed version. Include the selected login, disclosure and
  revocation flows. A successful local protocol simulation does not certify a
  provider login. Mark an unavailable host or sign-in method as unverified.
- <a id="vendor-clis"></a>**Vendor CLIs.** Nobody has signed in to these with a real account. For each of
  Antigravity, Grok Build, Mistral Vibe, Kimi Code, Qwen Code, MiniMax Code and OpenCode, on macOS and on Windows,
  with an account that may be used for tests:
  1. Without the program, open its provider, press "Install and sign in", press Enter in the terminal and close it
     when the installer is done. Koda must find the program, also when Koda was started from the Dock or the Start menu.
  2. Accept the notice and sign in. The page must show the login and the real names of the models.
  3. In "Ask", let an agent change a file in the project, change a file outside of it and run a command. Koda must ask
     before each. In "Plan only" none may happen. For MiniMax Code use "Edit files": "Ask" must not be offered.
  4. Allow one command for good in the program's own settings and run it from Koda. It may run without a question; the
     notice says so.
  5. Sign out in the program. Koda must say "Signed out" after the next check.
- **Keys of a plan.** With a key of Kimi Code and one of the M Plan of MiniMax: connect, compare the list of models
  with the one of the vendor, change the reasoning level, run one turn with a tool, and check that the price reads
  "Price unknown".

- **M12, calls over the bridge (L05 §5.6, ADR 0209).** For Codex, Claude Code, Copilot and Grok, each
  signed in: ask an agent in the mode `ask` to create another agent. Koda asks once, in the chat.
  Allow it after more than five minutes and check that the agent exists and that the agent says so.
  Refuse the next one and check that it says that you refused, not that an error happened. Ask for
  three web pages at once and answer the questions in any order. Restart nothing: no row may say that
  Koda closed. With Grok, note if it asks a second time for the same call.
- **M12, a server of the person in Codex.** Add an MCP server to `~/.codex/config.toml`, and let the
  agent use one of its tools. Koda asks about `server · tool`, and the tool runs after a yes.
- **M12, a new version of Codex.** Run `codex app-server generate-ts --out DIR` and compare the methods
  of `ServerRequest` with `CODEX_SERVER_REQUESTS` in `test/fixtures/codex-frames.ts`. A method that is
  missing there needs an answer in `codex-requests.ts` before the version enters `runtimes.json`.
- **M18.** Repeat the [runtime and project measurements](../plan/m6-reports/measurements.md)
  on the L27 reference machines. Report the first call separately from warm
  p95, the one-MiB patch received at the window, and a same-input Git comparison
  for slow status reads. For B24 record both payload counts, parser calls and
  p99 event loop delay. For B25 check the three oversized exclusions and verify
  that the real index, HEAD and unrelated files stay unchanged.
- **M12 effort.** With a signed-in Claude Code, update an installation that was connected before and
  start it. Without touching the connection, the composer must show the effort slider for a Claude
  model, and an agent must keep the level that was saved. Send one message at `low` and one at `max`
  and compare the thinking. Time the sign-in test: the list of models must not add more than a few
  seconds. With a signed-in Codex, check that GPT-6.2 Sol ends at Ultra and that its `max` still has
  the drawing of the maker. Send a task with parts at Ultra in the mode "Ask first": helpers start,
  each of their commands asks in Koda, and the turn ends with their use on the ledger. Connect an
  Anthropic API key and compare the levels with the table in
  [L04 §5.6](../spec/logic/L04-providers-models.md#56-effort-levels-and-the-ui). No call may fail
  with a message about effort or thinking.
- **M25.** In an authorized test repository, compare a pull's head and base with
  the revision shown by the provider. Change the revision before submitting an
  inline review and check that the stale operation stops. Refresh, select a
  current note for a comment-only review and compare the receipt with the new
  comment. Keep the other notes local. Use a disposable resource on which the
  account can remove the comment, then remove it. Sending the note privately
  to an agent is a separate action and must publish no review.
- **M12, permission modes.** With a real Codex login and then a Claude Code login, in a disposable
  project: choose Auto-edit in the chat, let the agent change a file and run the tests, and answer
  "Always allow". The same command asks no more, also after a restart of Koda. Choose Full access in
  the chat of an agent that asks, and accept the limits of the CLI: edits, commands, a new web address
  and a delete of one file go on without a question, and `rm -rf ~/nothing-here` still asks. Change the mode
  while a command is waiting for an answer: the next request follows the new mode. Choose Ask first
  in the middle of a turn: the next command asks, and no call of a tool of Koda fails.

- **A project without Git (L20 §5.3.1).** On macOS and Windows add a folder with no repository, also one in
  Documents, in iCloud Drive or OneDrive and on a USB disk. macOS asks for the folder once. Trust it, start a chat
  there and let it write a file. Run `git init` in a terminal while the project is open: the page turns into
  Changes and the trust stays. Rename `.git`: it is a folder again. Take the disk out: the project
  stays what it was. Repeat on an SSH host with a folder that has no repository.

## Desktop use

These steps extend M7, M8 and M9. The [spike](../research/spikes/desktop-driver-x11.md) says what
was measured on X11. Note for each step what was seen, never what was typed.

- **M7, M8, stop.** Hold a key with a long `type` of the agent and press the stop shortcut. The input
  ends at once, no modifier and no mouse button stays down, and the sign and the panel go. Repeat
  with **Stop** on the sign, and with the Core process ended by hand.
- **M7, M8, text.** Let the agent type `ação ~ 日本 😀` in a native field and in a browser, with a US
  and an ABNT2 keyboard.
- **M7, M8, displays.** Use two displays with different scales, the second one left of the first.
  A click lands where the picture shows it on both. Remove the display of the session and check that
  it pauses.
- **M7, M8, panel.** Answer in the panel with a click while the agent works in another application.
  That application stays in front and the next key of the agent goes there. Check the same on X11
  with a window manager (M9).
- **M7, M8, own windows.** Open a file dialog of Koda and undocked developer tools. While either is
  open the agent can click nowhere.
- **M7, M8, capture.** The sign and the panel are absent from the picture of the agent.
- **M7, permissions.** Refuse Screen Recording, then Accessibility, and run the self-test. It reports
  each as missing or stale. Repeat with a plain black wallpaper and the permission granted: it passes.
- **M7, permissions of macOS.** The steps are [below](#permissions-of-macos).
- **M7, M8, idle time.** Check whether an injected event sets the idle time of the system to zero.
- **M8, elevated window.** Click an elevated window. The agent gets `computer.target_elevated`.
- **M8, buttons.** Press the stop shortcut over the desktop. The release of the right button opens no
  menu.

- **M9, Wayland, first start.** On GNOME and on KDE Plasma, each with a screen at 125 %, turn desktop
  use on and start a session. The desktop asks once. Choose the main screen. A click lands where the
  picture shows it in each corner. The vault lists one entry "wayland-portal" that cannot be shown.
- **M9, Wayland, next start.** End the session and start another, then restart Koda and start a third.
  The desktop asks no more. Delete the entry in the vault: it asks again.
- **M9, Wayland, no.** Refuse the dialog, then give the screen without the input, then with two screens
  give the other one. Each time the agent gets `computer.permission_missing` and nothing moves.
- **M9, Wayland, end.** Take the screen back in the indicator of the desktop while the agent works.
  The session ends as failed within two seconds. Repeat with `systemctl --user restart
xdg-desktop-portal` and with a changed scale. The next start works.
- **M9, Wayland, stop.** Let the agent drag, press the stop shortcut, then look: the indicator of the
  desktop is gone and no button or modifier stays down (`wev` or `libinput debug-events`). Note
  whether the shortcut works at all, and whether the sign stays on top.
- **M9, Wayland, input.** Scroll one notch down and one to the right, double-click a word, type
  `ação ~ 日本 😀` with a US and an ABNT2 layout. Click on an answer of Koda while the agent clicks.
  Note whether an injected event sets the idle time to zero.
- **M9, `uinput`.** On Sway without a RemoteDesktop portal, start a session: it is not available. Turn
  the opt-in on, read the question and refuse: the setting stays off. Accept. Without access to
  `/dev/uinput` the start is refused. Give your account access with a udev rule of your own, log in
  again and start. `libinput list-devices` shows "Koda virtual input" only during the session. Repeat
  the steps for the stop and for the input, with the layout of the first and of the second place.

## The frame of the window

These steps are for ADR 0211. No test sees what the system draws behind a window. Do each step in the
dark and in the light theme of Koda, and once with the theme of the system set to the other one.

- **macOS, look.** Put the window over a white page, a black terminal and a colourful picture. The bar,
  the sidebar and the strip take a soft colour from what is behind, every word is easy to read, and the
  page stays opaque. Move the window: the colour follows. There is no violet light.
- **macOS, words and glass.** The cover of the material is assumed there, so judge both. Put the frame
  over an all white window and then over an all black one. Can you still read the quiet words: the
  times, the last messages, the row that is chosen, the keys in the search field? And can you SEE that
  what is behind changed? If a word is hard to read, `--frame-tint` is too low; if you see no
  difference, it is too high. Keep a screenshot of
  each: ADR 0211 has no measurement yet.
- **macOS, window.** The corners are round and the window has its shadow. At the start, at a reload and
  while you resize it fast nothing flashes white, black or see-through. Full screen, a second space and
  Stage Manager look right. Click another app: the frame becomes quiet and still readable.
- **macOS, less.** Turn "Reduce transparency" on while Koda runs: the frame is solid at once. Turn it
  off: the blur is back. Repeat with "Increase contrast".
- **Windows 11, look.** The same look over a white, a black and a colourful window. Maximise, restore,
  snap to a half, drag to a screen with another scale: no black or white edge, no frame of the system,
  and the three buttons stay visible and answer in both themes.
- **Windows 11, words and glass.** The same two questions over white and over black, and over a red and a
  blue window. Acrylic evens out light and dark, so the difference is in the colours.
- **Windows 11, less.** Turn "Transparency effects" off and on while Koda runs, use the battery saver, and
  turn a contrast theme on. The frame is solid and readable in each.
- **Windows 10, Linux.** The frame is solid, and the appearance settings do not offer "Translucent frame".
- **The setting.** Turn "Translucent frame" off and on. It changes at once, without a flash, and stays
  after a restart.
- **Other windows.** The note of a data update has the theme of the system. The sign and the panel of
  desktop use look as before.

## Permissions of macOS

The guide of [16-permissions.md](../spec/16-permissions.md) was built without a Mac. Use a signed package in
Applications. Repeat the steps with (a) on macOS 13 or 14, 26 and 27.3 or later; 27.0 to 27.2 if there is
one. Before each step run `tccutil reset All dev.koda.app` in Terminal and start Koda again.

1. **The list (a).** Settings → This computer. Seven rows, each with a reason and a state. Nothing asked
   anything at the start of Koda.
2. **Microphone (a).** Press the microphone in the chat. macOS asks. Refuse. Press it again: System Settings
   opens at Microphone, and the guide beside it points at the switch and offers no drag. Turn it on. The
   guide is glad, goes, and Koda comes to the front. macOS may offer "Quit & Reopen" itself: choose Later and
   dictate.
3. **Accessibility and the screen (a).** Press Allow at Accessibility. Up to 27.2: the page opens, the
   guide stands beside it with two dots, and the icon can be dragged from it into the list. On 27.3 and
   later see the next step.
4. **The two lists of 27.3 (a).** Close System Settings, press Allow at Accessibility and write down which page
   opens: "System & App Protection Override", "Accessibility" (only assistive tools, nothing can be added),
   the top of Privacy & Security, or none. Repeat it with System Settings open at another page. If it is not
   the first one, follow only the sentence of the guide: it has to lead there. Write down whether
   `open "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_Accessibility"` in
   Terminal does the same. No question of macOS comes up, and Koda is under "Recently Requested" behind the +.
   Drag the icon onto the list itself and write down whether it takes it. Do the same with Screen & System
   Audio Recording, in its first list. Then press + and drop the icon on the window that opens: Koda is
   selected there.
5. **What "Choose Apps" allows.** On 27.3 choose one app, not "Bypass System Protections". The guide sees the
   permission. Check that an agent can click in that app, and what it is told in another one. Choose no app at
   all: write down what the row in the settings and the self-test ("Check") say.
6. **The screen (a).** The second step follows without a press. After the switch the guide says that Koda
   has to restart. "Later" leaves the row "Ready after a restart". "Restart Koda" asks when an agent works, and
   Koda comes back with the same chats. The row says Allowed.
7. **The name in the lists.** In the steps 2 to 6 macOS lists Koda and no "Electron" or "Koda Helper", also
   after the guide watched the screen for some seconds (`screen-check` is a process of its own).
8. **The window.** Move System Settings, also to a second display left of the first with another scale: the
   guide follows. Make it as wide as the screen: the guide covers only its sidebar. Minimise it: the guide
   hides. Close it: the guide closes. Drag the guide away by its card: it stays there. Start from a
   full-screen Koda: both windows are on the same desktop.
9. **The focus.** Type in System Settings while the guide appears: no key is lost. A click on a button of
   the guide does not bring the main window of Koda to the front.
10. **Keyboard and VoiceOver.** Control-F6 moves to the guide. Tab reaches each button, Escape closes it.
    VoiceOver reads the title and the sentence of each scene.
11. **Reduce motion.** Turn it on in macOS, then only in Koda: the guide stands still in both cases.
12. **Notifications.** "Send a test" shows one. Turn them off in System Settings and send another: the row
    says Not allowed, and its button opens the page of Koda.
13. **Folders.** "Check" makes macOS ask once for each folder. Refuse one: the row says Not allowed and the
    guide opens Files & Folders.
14. **Local network.** "Check" makes macOS ask. The second press opens its page. Write down whether
    `Privacy_LocalNetwork` leads to the page itself or only to the top of Privacy & Security.
15. **Login item.** Turn on "Launch at login", then turn Koda off in System Settings. The row says Not
    allowed and the guide opens Login Items.
16. **The disk image.** Start Koda from its disk image and from Downloads right after the download (macOS
    then runs a hidden copy). Allow at Accessibility asks to move Koda first. "Move to Applications" ends it,
    and Koda starts from Applications with its data.
17. **An update of the unsigned track.** Give Accessibility, install the next build over it. The row says
    "Not working", "Repair" says to remove the older Koda, and Allowed comes only after that.
18. **A development build** (`pnpm dev`). The guide says that macOS calls it Electron, and its icon adds
    Electron.app.

## Phones and hosts

These steps extend M13, M14, M15, M23 and M24. The spikes on [ssh2](../research/spikes/ssh2.md), the
[OpenSSH client](../research/spikes/openssh-client.md), [Windows hosts](../research/spikes/windows-host.md)
and [hosts in a container](../research/spikes/container-host.md) say what the hosted jobs already show.

- **M13, Tailscale on a Mac.** Do this with the Tailscale of the App Store and with the one of the
  website, without its command line tool. Start Koda from the Dock and choose Tailscale. The address
  appears, and no window of Tailscale opens or complains.
- **M13, Tailscale, HTTPS.** In a tailnet without HTTPS, Settings names it and its button opens the page
  of Tailscale. Turn HTTPS on there and do not touch Koda: the address comes within ten seconds. The
  first visit of the phone does not fail while the certificate is made. Note how long it took.
- **M13, Tailscale, what is missing.** With Koda open, quit Tailscale, turn it off, and sign out. Turn
  remote access on in each state. Each has its own sentence, and Koda goes on by itself afterwards. Start
  the computer with both set to open at login: remote access is on without a press.
- **M13, Tailscale, a port.** Run `tailscale serve --bg 3000`, then turn remote access on. The address
  has port 8443, the page at 443 still works, and the QR code carries the port. The phone pairs,
  installs the app, connects over cellular data and gets a push there.
- **M13, Tailscale, a crash.** End Koda with Force Quit, start it, change its port in Settings.
  `tailscale serve status` shows one mapping of Koda. Turn remote access off: it shows none.
- **M13, phone.** Install the PWA on iOS and on Android, close it and open it again without a network.
  It shows its last state and says that the desktop is away. Receive a push while it is closed, on
  iOS with the installed app. Turn the biometric check on, lock the phone and open the app.
- **M13, home screen.** Remove an older Koda from the home screen first, because a phone keeps the icon
  that it was added with. Add Koda on an iPhone with Safari and on an Android phone with Chrome, from the
  address of the code, once directly and once over a relay, and once right after the page opened. Each
  shows the logo, the violet bot on a dark ground, with the name "Koda", and no letter, no picture of the
  page and no white edge. On Android try a round and a square shape of the icons: the bot is whole. On iOS
  look at the dark and the tinted icons too.
- **M13, hand.** On an iPhone with the installed app and on an Android phone, open a conversation and press
  the field: the keyboard comes up under the composer, the bar stays on top, and the page does not zoom.
  Open More, pull the sheet down, rotate the phone. Nothing lies under the line at the foot or under
  the camera, and the bar of the system has the colour of the page in both themes.
- **M13, answer.** Let an agent ask for an approval, answer it on the phone, then ask again and answer
  at the desktop first. The phone shows that it is too late.
- **M13, sleep.** Put the computer to sleep for ten minutes with the phone connected. After it wakes
  the phone connects without a new pairing.
- **M14, relay.** Run the relay from the image on a server with a public certificate and behind a
  reverse proxy. Pair over a mobile network, change to Wi-Fi in the middle of an answer and read the
  whole answer afterwards. Stop the relay: the desktop says so in Settings.
- **M15, sign-in.** Connect with a key of the agent of the system, Pageant, a security key, a key with
  a password, a password and a jump host. Then the same host with **The ssh program of this computer**. A changed host
  key stops each of them before anything is sent.
- **M15, both modes.** On each system run a command, edit a file, open a terminal, forward a port and
  stop a command that has children. Install the Core of the host, repeat, then cut the network for a
  minute during an answer. The answer is complete afterwards and nothing ran twice.
- **M15, Windows.** Turn an antivirus program on that scans scripts, and repeat with a policy that
  blocks `koda-winsup.exe`. Files, commands and the end of a tree of programs work with both. Try a
  person without administrator rights and a home folder on another drive.
- **M15, no sandbox.** On a host where the sandbox does not start, a command is refused with the
  reason. Allow commands without a sandbox for that host in Settings, and it runs. Take it back.
- **M23, alone.** Turn **Run on its own** on for a host, install an automation for the next quarter of
  an hour, quit Koda and restart the host. On Linux do it with lingering on and off, on macOS log in,
  on Windows log on and repeat with the task that runs without a logon. The automation ran once, and
  the desktop shows its run after the next start.
- **M23, leave.** Turn it off, remove the host, and look on it: no service, no task, no `~/.koda`
  folder of this desktop and no process stays.
- **M24, take-over.** Take over a page of the browser on a host, sign in by hand and give it back.

## Desktop use on a host

These steps extend M24. They need a Mac and a Windows computer with a person at the screen, each as a
host of another computer with Koda on it, and desktop use on. CI has no person and no permission, so
nothing of this section was seen before the first run. Note what was seen, never what was typed.

- **M24, Mac, first session.** Log in at the Mac and ask an agent of the host for a screenshot. macOS
  asks for "Koda Desk" and never for `node`, `sshd` or a terminal. No notice about a background item
  appears. The agent says which permission is missing. Give Screen Recording, ask again, then give
  Accessibility and ask once more. The third session works without a new login.
- **M24, Mac, own permissions.** Let the agent run `screencapture /tmp/a.png` on the host. macOS
  refuses it or the picture has no windows: the permission did not reach the shell.
- **M24, Mac, update.** Install a Koda whose `koda-desk` is the same. The next session works without a
  question. Install one with another `koda-desk`: on a signed build it still works, on an unsigned
  one the card says that the permission has to be renewed, and it works after that.
- **M24, Mac, pictures.** Use a Retina screen and a second one with another scale, left of the first.
  A click lands where the picture shows it on both. The sign is on the screen and not in the picture.
  Repeat on macOS 13, which takes the older way to a picture.
- **M24, Mac, text.** Let the agent type `ação ~ 日本 😀` with a US and an ABNT2 layout, and press
  `cmd+a` and `cmd+c`.
- **M24, Windows, first session.** Log in at the screen and connect over SSH with the same account.
  Ask for a screenshot. No console window appears. Task Scheduler shows no `koda-desk` entry once the
  sign is there. Repeat with an account that is an administrator and with one that is not.
- **M24, Windows, pictures.** Use a screen at 150 % and a second one at 100 %, left of the first. A
  click lands where the picture shows it on both. The sign is not in the picture (Windows 10 2004 and
  later).
- **M24, Windows, higher rights.** Let the agent click in Task Manager started as administrator. The
  agent gets `computer.target_elevated` and nothing happens there. Open a prompt for rights: the
  session ends or waits, and no picture of it is taken.
- **M24, Windows, Remote Desktop.** Repeat the first step in a session of Remote Desktop, then close
  its window without logging out. The agent gets no picture any more.
- **M24, nobody there.** On both: lock the screen in the middle of a session, lock it before one, log
  out, and switch to another user. Each time the agent hears that nobody is at the screen. No picture
  is black, and nothing is typed into the field for the password.
- **M24, stop.** On both: let the agent hold a drag, then press Stop on the sign of the host. Repeat
  with the stop shortcut and the kill switch at the desktop, with the cable of the network pulled, and
  with the Core of the host ended by hand. No key and no button stays down and the sign goes.
- **M24, end.** On both: forget the host. `~/.koda` is gone, `launchctl list` and Task Scheduler name
  nothing of Koda. The entry "Koda Desk" in the settings of macOS stays until the person removes it.

## A host that Koda has no build for

The tests play such a host with a fake `uname` on Linux, and the `portable` bundle has run on Linux with
its own Node only. Use a FreeBSD with an account of its own, over SSH.

- **Before the install.** Without Node the card names Node 24 and "Install Koda" ends with the same
  reason. Install an older Node 24 without `serialize`: the answer is the same. Install the newest one.
- **The question.** "Install Koda" asks with the risk. Cancel installs nothing, and neither does a
  message there. After the yes a message runs, a terminal opens, takes Ctrl+C and another size, and a
  search finds a word.
- **Stop and update.** Close the connection and come back: the same Core answers. Install the next
  version: it asks no more, the old Core stops and only one runs (`ps`).
- **A new machine.** Delete `~/.koda` on the host. "Set up again" asks again.

## Updates and the way back (M3, M4)

Only a signed build can show these. Use a test repository, a test signing key and two versions, A and
the newer B. The feed of B is signed with the key in the manifest of A.

- **macOS and Windows, signed (M4).** Install A. Wait 30 s or press "Check now": B is downloaded with a
  percentage, then "Update ready". Start an agent and press "Restart now": Koda asks. Choose "Restart when
  idle" and let the agent end: B starts by itself, and says "Updated to". Do it again with a quit in place
  of the button. Sign B with another certificate: About says "Update failed verification" and A stays.
- **AppImage (M4).** The same. Change one byte of the file in the release: it is refused, and no file with
  the end `.koda-update` stays beside the AppImage. Make the folder read-only: About says that the update
  could not be installed.
- **Unsigned macOS and Windows, `deb` (M3).** B is only offered. "Download" opens the page of B, and the
  sentence about the first start is what the system then shows.
- **No false alarm about changed data (M12).** On macOS, signed: change a limit in Settings, import an
  agent, quit and start again, update A to B, and force a restart of the Mac right after "Always allow".
  Each time the Inbox has no "Data that protects you was changed outside Koda" and the modes of the
  agents still hold. Wait a minute before the answer to the question of the Keychain: agents ask until
  the answer and no longer after it.
- **The way back (M4).** Update A to B, write a message, and end the Core of B three times in a minute.
  Safe mode offers "Go back to Koda A" with the size and the date. After the yes the page of A opens and
  the steps are shown. Install A: the data is the one from before the update, `backups/` has the
  `rolled-back-` file, and B is not offered until "Install anyway" or a version C.

## Context checks on reference devices

These checks extend M17 and M18 above. Record the exact build, OS, device and
credential source by label. Retain only sanitized evidence.

- With an authorized provider account, compare the native search and usage results
  with the provider's receipt. Try one small document at a known price, hold the
  next batch at the configured limit, then resume. Confirm that the first batch
  was charged once and that no network request crossed the paused boundary.
  [Provider observations](verify-log.md#direct-provider-search) distinguish SDK
  requests and simulated responses from a live vendor result.
- Run the [memory, ingestion and query workloads](verify-log.md#m4) on the
  reference Mac and Windows machines. Include English and Portuguese OCR,
  a large provider rebuild with the vault locked and unlocked, and the same
  20 MB PDF during streaming and report reads. Measure event-loop delay, peak
  worker memory and the slowest transaction separately. Report cold and warm
  samples. Keep reference-machine results distinct from virtual CPU runs.
- Repeat [the frame tests](frame-isolation.md) on the signed build using the
  native network stack and a controlled endpoint. Verify the permitted origin,
  revocation and expiry, sibling previews, blocked redirects and DNS hints on
  Windows and macOS. Use a calibrated observer for packet claims. Record actual
  OS file grants, display protocol registration, image loading and cancellation
  across restart separately from injected chooser results.

## Microphone and dictation

Record these for macOS on Apple silicon, macOS on Intel, Windows 11 and Linux. The rules are in L14
§5.5.1 and §5.5.2.

- On a Mac where Koda never asked (`tccutil reset Microphone dev.koda.app`), open System Settings,
  Privacy & Security, Microphone: Koda is not in the list. Press the microphone of a message. macOS
  asks with the sentence of Koda, and the recording starts after "Allow" in the same press. Koda is in
  the list now.
- Reset again and refuse. Koda says that macOS does not let it, and "Open System Settings" opens the
  page of the microphone. Turn Koda on there. macOS offers to quit Koda; after that, dictation works.
- Update an unsigned build and dictate. macOS may ask again, because its signature changed. Record
  what it did, and that no recording was silent without a word about it.
- On Windows, turn off "Let desktop apps access your microphone" and dictate. The sentence names
  Windows and its button opens that page. Turn it on and dictate without a restart.
- Dictate without a microphone, with one that is muted in hardware, and while a call in another app
  holds it. Each has its own sentence.
- Download the speech model over a home connection. Cut the network in the middle: the window says so,
  and the download goes on from there after the network is back. Quit Koda in the middle and start it
  again: it goes on. Remove the model in Settings, Providers, Voice and see the space come back.
- Dictate one Portuguese and one English sentence with the network off. Record the seconds and the
  processor. Leave Koda for six minutes and check that its memory went down.
- On a Mac with an Intel processor, the window offers only a provider.
- From a paired iPhone and an Android phone, dictate with the model of the computer.
- With no speech model connected, "Read aloud" uses a voice of the system on macOS and Windows. On
  Linux without `speech-dispatcher`, the entry leads to the settings.

## Evidence per release

Record one row per item, version and platform. For M16 record separate results for discovery,
permission mediation, private bridge transport, sign-in, sandbox, reattachment, host execution
and one-shot capabilities. The detailed expectations are in L05 §10.1.

| Item | Version and commit | Track | OS and device | Tester | Date | Result and evidence |
| ---- | ------------------ | ----- | ------------- | ------ | ---- | ------------------- |

## Platform checks that still need automated tests

These tagged criteria use OS-specific runners. A checklist entry here gives them **no** coverage credit.

- On macOS, exercise the Keychain anchor (L03 AC 36), filesystem races and real confinement
  (L09 AC 12, L09 AC 26, L09 AC 45) and host helper signing (L29 AC 25).
- On Windows, exercise OpenSSH drivers (L08 AC 33), scenario S16 invariants (L28 AC 8,
  L28 AC 9, L28 AC 14), the host bundle (L29 AC 18) and removal (L29 AC 20).
- On both OSes, keep evidence for reference benchmarks (L27 AC 14) and the package matrix
  (L29 AC 2).
