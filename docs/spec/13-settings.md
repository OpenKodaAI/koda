# 13 — Settings

Owner: `features/settings`. Route `/settings/:section?` (default `general`).

Layout: twelve pages as plain words on the left (`PageNav`), with a search field above them that finds a
setting on any page and highlights the match. Content right (max 760px), no side panel. An arrow leads
back to the page the person came from.

On a phone `/settings` is the list of these pages with their signs, and a page has an arrow back to the
list and its own name in the bar. The app of the phone leaves out what only the computer has
(`rowsAbsentOn`): Shortcuts, the start with the system, the key that sends, the question before
closing, the workspace folder and the review of earlier settings.

| Page              | Sections, one under another      |
| ----------------- | -------------------------------- |
| **General**       | Profile, General, Language       |
| **Appearance**    | Appearance                       |
| **Notifications** | Notifications                    |
| **Shortcuts**     | Shortcuts                        |
| **Agents**        | Agents, Memory, Automations      |
| **Safety**        | Permissions & safety             |
| **This computer** | System permissions, Computer use |
| **Providers**     | Providers, Voice, Labs           |
| **Integrations**  | Integrations, Git, Tasks         |
| **Devices**       | Hosts, Remote access             |
| **Privacy**       | Privacy & data                   |
| **About**         | About                            |

`/settings/:section` takes the name of a section: it opens the page that has it and scrolls to it, so a
link stays right when a section moves (`lib/settings-index.ts`). Another page starts at its
top.

A section is a list of **setting rows** on the page, without boxes and without lines: label on the left,
control on the right, min height 44px. A description is in
sight only for a risk, a cost, a loss or something to do first (`lib/in-sight.ts`, R5810); every other
one is behind the mark after the label. A group has a title when it has more than one row or when the
title says something that its row does not; without one the title is for screen readers only. Groups that few people change (limits, times,
maintenance) are **folded** under their title and open by themselves when the search finds a row in
them. Numbers have − and + and take the arrow keys (R5775).

| Section                  | Rows                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Profile**              | Photo · Display name · Email. A field saves when it is left or on Enter; Escape puts back what is stored.                                                                                                                                                                                                                                                                                                                                            |
| **General**              | Launch at login (switch) · Keep the computer awake (switch, on) · Default landing page (select) · Send messages with (Enter / mod+Enter) · Confirm before closing with running agents · Default permission mode · Workspace folder (path + Change) · Restore defaults (page header).                                                                                                                                                                 |
| **Computer use**         | See below.                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| **Appearance**           | Theme (three live cards) · Translucent frame (ADR 0211) · Agent activity (Compact / Normal / Verbose, 04-chat "Work rows"; also in the `⋯` menu of a conversation) · Density (Comfortable / Compact) · Interface font size (slider 12–15) · Chat width (Narrow / Comfortable / Wide) · Animate agents (switch) · Reduce motion (switch) · Usage shown as (used / remaining) · Status bar detail (compact / detailed) with a mini live preview.       |
| **Language & region**    | Language (English / Português (Brasil) — applies immediately) · Date format · Time format (12h / 24h) · Timezone.                                                                                                                                                                                                                                                                                                                                    |
| **Notifications**        | Needs you · Agent finished · Agent failed · Mentions, each with its icon · Sounds · Do not disturb, with its hours on a line of the day · Badge the app icon · Paired devices. One menu "Preview" in the title asks the Core for a real test notification of the kind that is picked (R5812); the window shows none of its own.                                                                                                                      |
| **Automations**          | Limits of runs · Wake this computer to run schedules, with its OS note · Address that the internet can reach and local port · Webhooks through the relay, with its risk (works while remote access goes over a relay; Slack and WhatsApp need a tunnel) · Webhooks at other services with state, details and Remove. Address, port, relay and wake change only on the computer that runs Koda.                                                       |
| **Shortcuts**            | Search field; grouped list (General, Navigation, Chat, Code) of action → `Kbd` keys, click to rebind (recording state: "Press keys…"), conflict warning, Reset all.                                                                                                                                                                                                                                                                                  |
| **Providers**            | The logos of the connected providers; each opens that provider. A provider with an error has a line of its own; one that was never connected is not listed. "Manage" opens the Models page (R5811) · Retries, limit of a connection test, how often the model list is refreshed.                                                                                                                                                                     |
| **Voice**                | Dictation: turn speech into text with (Automatic, This computer, a connected model), the way used now · Speech model of this computer: size, host, progress, cancel, remove · Language you speak · Microphone: what the system says, "Ask now" before it was asked, its page after a no · Try dictation · Read messages aloud with a model or a voice of the system (L14 §5.5). The microphone of the chat leads here.                               |
| **Labs**                 | The CLIs of agents, each with its logo, state, logins, menu and switch · Add an ACP agent · Limits of the processes.                                                                                                                                                                                                                                                                                                                                 |
| **Integrations**         | The logos of the connected integrations; one that needs attention has a line of its own. "Manage" opens Integrations (R5811) · MCP Apps, with its risk · Programs for MCP servers: Node.js and uv with version and place, and which copy is preferred. The account of a Git profile is in Git.                                                                                                                                                       |
| **Remote access**        | Allow remote access, with what works now (addresses, relay, error) · Way in (this computer only, Tailscale, tunnel, local network, relay) with the fields and the risk of that way · Port · Keep this computer awake · Device lifetime · Devices with their rights, last visit and menu · Pair a device. See below.                                                                                                                                  |
| **Hosts**                | The computers that Koda reaches over SSH, with state, sandbox, details and menu · Add host · Time limits (pause while this computer is away, stop when idle, keep closed sessions, look for changed files). See below.                                                                                                                                                                                                                               |
| **Git**                  | Profiles (see below) · Default branch prefix · Auto-fetch interval · Create worktrees in (path) · Co-author agent commits · Open PRs as draft.                                                                                                                                                                                                                                                                                                       |
| **Privacy & data**       | Send crash reports (switch, off by default, with what is sent, the address and how the last one went) · Export diagnostics · Crash reports folder · Store conversations locally (path, size) · Export all data · Workspace storage limit · Keep detailed usage for · Refresh the model list online · Clear memory for all agents (danger) · Delete all data (danger, ConfirmDialog) · Remove Koda from this computer (danger).                       |
| **Tasks**                | Sources: the Linear teams and Jira projects whose issues are tasks (L17 §9). Add one from the list of the account, or by its id or key; see how its people and states map, choose what comes in and what Koda may write back.                                                                                                                                                                                                                        |
| **Agents**               | Workspace lead (any agent that is not archived; a paused lead is named as paused) · Everyone reads the channel (on by default; off, only the lead answers a message that names nobody) · Runs at the same time · Resume interrupted runs · Load tools on demand above · Keep deleted files for · Channel limits (assignments per request, agents working in one channel, levels of delegation, helpers per run) · Archived agents with "Bring back". |
| **Permissions & safety** | See below.                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| **About**                | The logo, version, "Check for updates" with what the updater says (L29 §5.5), changelog link, licenses, GitHub repo, "Made open source".                                                                                                                                                                                                                                                                                                             |

Changes apply immediately (no Save button), with a subtle "Saved" tick next to the changed row.
Theme, language, density, reduce motion and mascot animation are wired to `usePreferences` for real.

## Remote access

- The ways in are five tiles, each with a mark. Under them a small picture shows the way from the
  phone to this computer, with what the **chosen** way needs and its risk (R5813).
- A way in that needs an address asks for it first and is saved together with it: the Core refuses
  the one without the other. The command for a relay carries the room of this computer. A tunnel and
  a relay say who can read what.
- Under the switch, a problem with Tailscale is one sentence with the next step, and a button when a page
  of Tailscale solves it: get it, approve this computer, turn on HTTPS. The switch stays on, and the
  section says that Koda looks again by itself. The state follows without a press (L24 §5.1.1, R5904).
- **Pair a device** shows a QR code, its text and the time that is left. When a device takes the
  code, the dialog shows six digits to compare, what the device may do and for how long. Read is
  always on, chat is on at first, everything else is off. Closing the dialog ends the code.
- A device that expired, that was revoked or whose address changed says so in its row.
- All of this changes only on the computer that runs Koda.

## Hosts

- The key of a new host is shown before the first connection. A **changed** key is an alert with
  both fingerprints next to each other, and nothing was sent to that host.
- The password, the passphrase and secret variables go through the secure form of the Core. The
  window never gets them back. "Test connection" lists its steps and stops at the one that failed.
- A host that another copy of Koda uses with the same data says so and offers "Use a new namespace". The
  dialog says that the automations installed there stay with the other copy.
- A row shows the state as a dot on the icon of the computer, the address, the system and the sandbox
  as a shield. The row itself opens the details; there is no word for it (R5814). It says "No
  sandbox" with its reason, "Limited Windows mode" with each difference, and that
  forwarding is off, when the Core found it so.
- The details have "Screen" and, when agents cannot use it, the reason in one sentence: no signed-in
  desktop, Wayland, a system or a processor without the program yet, or the switch in Computer use.
- "How Koda works there" is a choice of the host dialog: only commands over SSH, or a Koda of its own
  on the host that goes on while this computer is away.
- "Koda on this host" says what is there: its version, what it needs, and the steps while Koda is
  installed or updated. An update waits until the host has no work, or a person stops the runs after
  a question. A host with a newer Koda points to the update of this computer.
- **Run on its own** is in the details of a host with Koda on it (L24b §5.33). The dialog says what
  the person agrees to before it can be turned on, and asks a second time when nothing would delete
  the credentials. It also has the lease, the time for the credentials, the share of the budgets,
  the address for webhooks and "Let my devices answer this host". The panel lists the automations
  there, shows the room for the relay and pairs a device that only reads and approves.
- **Still to clean up** lists the hosts where something is owed: automations, credentials and access
  that were given to them. A host that nobody reaches can be given up. The page then lists what the
  person has to change at the service (R5015).
- What a host cannot do yet (the start with the computer) is not shown (R4930).

## Git profiles

A **Git profile** is who signs the work: a label ("Acme — work"), a service (GitHub, GitLab,
Bitbucket or Local only), the connected account of that service, author name and email, and signing
(none, SSH or GPG plus a key). Exactly one profile is the **default**. Each project uses its own pick
or the default (chosen in the project itself: code header and sidebar project menu); agents there commit, push and open pull
requests as it. Data: `@/shared/git-profiles` (store + pure rules), accounts from
`services.integrations.list()`, project counts from `services.code.repos()`.

**Profiles group** — the first group of Settings → Git, with one line under its title: profiles are
chosen per project; projects without a pick use the default. "Add profile" sits at the end of the
title line. Each profile is a row inside the group (no nested cards, no pills):

- service logo (`BrandIcon`; a neutral drive icon for Local only), label, plain "Default" on the default;
- `Name <email>` (email in mono) · account handle (or "Local only") · "Signed · SSH/GPG" when signing;
- "N projects" at the end (projects that follow the default count for it), then a `⋯` menu:
  Make default (not on the default), Duplicate, Remove;
- when the connected account is expired, rejected or no longer exists in the integration, a quiet
  warning line ("The GitHub account needs a new sign-in.") with a "Sign in again" link to Integrations.

Clicking a row opens the editor. With no profiles the group shows one sentence and "Add profile".
Settings search finds the group by "profile", "account", "author", "sign", "GitHub", "GitLab".

**Profile dialog** (add, edit and duplicate share it): Name → Service → Account (the service's
connected accounts, default first; with none, a note and a "Connect an account" link to Integrations;
hidden for Local only, which shows "Commits only" instead) → Author name and Author email (prefilled
from the user, and the email from the account when its handle is an email; the email follows the
account until the person types their own) → Sign commits with None / SSH / GPG, plus the key field.
Rules come from `validateProfile`: a taken name shows at once; the other messages appear under their
fields on the first Save, which stays disabled until they are fixed. Duplicate opens the dialog
prefilled with "<label> copy". Esc closes; focus returns to the row (or to the new profile's row).

**Removing** asks first. A profile used by projects asks where they move (a select of the remaining
profiles, the default preselected; moving to the default leaves them following it). Removing the
default asks which profile becomes the new default (its projects move there too). Removing the last
profile says projects will have none. After removing, a toast offers Undo; "Make default" does too.

**Stayed global** in Settings → Git: branch prefix, auto-fetch interval, worktree folder, co-author
agent commits, draft pull requests. The former global "Commit author" and "Sign commits" rows are
gone; they live in profiles.

## System permissions

Every permission of macOS or Windows that a feature of Koda needs, in one place: what it is for, its
state and one button. On macOS the button leads to the question of the system or to the guide beside
System Settings. See [16-permissions.md](./16-permissions.md).

## Computer use

A section of its own (L23 §9), on the page "This computer" under the system permissions. A paired device sees them and changes nothing.

- **Browser** — whether agents may use one, which one, and whether it is there. A download shows its
  progress and, when it failed, why. Then the hidden window, the times, and how long Koda keeps the
  pictures of actions.
- **Control of this computer** — off at start, with the badge Experimental. On a Wayland desktop
  without a portal a switch for the virtual mouse and keyboard comes with its udev rule and "Copy
  rule". The system asks before it is stored.
- **Browser profiles** — each with its browser, its size and its last use. An unknown size says so.
  Rename and Delete are for named ones, "Clear data" is for all, and both delete steps ask. While a
  session has a profile open the row says which agent, and it cannot be cleared or deleted.
- **Saved sign-ins** — each with its sites and its last use, and never a value. "Allow on hosts" is
  off at start, its risk is beside it, and the system asks before it is stored (L23 §5.11).

## General

- **Default permission mode** — what it means stands under it. It is the mode of agents that are made
  from now on. When other agents have another mode, a line says how many, and "Use it for them too"
  gives it to them after one question. A mode that somebody chose in a chat stays (R5847). A paired
  device sees neither the line nor the button.

## Permissions & safety

What holds for every agent (L09 §9). Every row reads the Core and changes only after the Core has
stored the change. A refusal keeps what was typed and says why.

- **Kill switch** — "Stop all" acts at once. "Release" asks first and names the agents that stay
  paused, because releasing resumes nothing.
- **Integrity** — "Nothing changed outside Koda.", or the rows that Koda reset, each with what it is
  and what had happened to it, and "I have reviewed these". A signature that could not be read has
  a row of its own with "Confirm these settings".
- **Rules** — a rule in words, whose it is, whether further arguments count, whether it also holds
  when nobody is there, and how often it was used. A switch turns it on and off; `⋯` has Edit and
  Delete, and Delete asks. Rules from another device come first, with "Waiting for you", Confirm and
  Discard, and have no switch until they are confirmed. The editor covers commands, a pattern of
  files, one file or folder, a host and a tool. A rule about who may receive a message keeps its
  recipient: that is chosen on an approval or in an automation.
- **Hosts** — two groups of chips, "Can receive data" first and then "Download only", each host with
  its agent if it has one; add and remove (R5817).
- **Budgets** — a run and an agent's day, then the budgets of single agents. The monthly budget of
  the workspace stays in Reports, and this group links to it.
- **How long approvals stay open** and **Limits** — numbers with their unit. Enter or leaving the
  field saves, Escape puts the stored number back, and a number outside the range is explained.
- **Sandbox** — one entry per computer with its state and the reason. "Run commands without a
  sandbox" states the risk before the first time. Then the extra folders that commands may read and
  the extra protected paths.
- **Decision log** — opens the newest decisions with their reasons; how many days Koda keeps them.

A paired device sees the section, but only the computer that runs Koda changes it. The kill switch
can be pulled from anywhere.

## Acceptance

- Switching theme and language updates the whole app instantly.
- Settings search filters rows across sections and shows an empty state.
- Settings → Git lists the Git profiles; adding, editing, making default, duplicating and removing
  (with Undo) work, and removing a used or default profile asks where its projects go.
- Settings → Permissions & safety confirms or discards a rule that another device made, and the rule
  allows nothing before that.
