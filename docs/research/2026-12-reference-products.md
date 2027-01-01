# Teardown: Grok Bot, OpenBot, Orca

All three products exist and were fetched directly. Everything below is from the cited pages unless marked **Inference** or **Not documented**. Several docs were long and only partly read, notably the OpenBot architecture files and changelog.

## 1. Grok Bot (closed, cloud-first)

**What it is.** "AI teammates" that each work on a cloud computer and ask for approval when needed. Platforms are macOS, iOS, Slack, Microsoft Teams and meetings (Meet/Zoom/Teams); the docs also mention Windows, Linux and Android builds. It is closed source, bundled with paid Grok/Cursor plans, and its tech stack is not documented. [product](https://grok.com/product/bot), [docs](https://docs.grok.com/grok-bot/overview), [settings](https://docs.grok.com/grok-bot/settings-and-notifications)

**Agents.** [bots](https://docs.grok.com/grok-bot/bots), [how it works](https://docs.grok.com/grok-bot/how-grok-bot-works)

- Creation takes only a name, avatar and optional label. There is no instructions field: you state the job in the first message and ask the Bot to remember it.
- There is no model or effort picker; the product chooses the model.
- Memory is per Bot (preferences, rules, dated work log), with facts about you shared across Bots. There is no memory screen; you edit it by asking in chat.
- A "primary Bot" coordinates the others. Duplicating a Bot copies profile, skills and routines, but not memory.
- All Bots share one cloud computer (files, terminal, browser sign-ins), and you can watch each Bot's screen live.

**Skills and routines.** [skills/routines](https://docs.grok.com/grok-bot/skills-routines-and-automations), [triggers](https://docs.grok.com/grok-bot/routine-triggers)

- Skills are saved by asking in chat, or via "Teach a task" (a screen recording of up to 10 minutes that becomes a draft skill).
- Routines are created in chat with natural-language schedules (minimum 5 minutes apart). Each has Pause/Resume, Test, Edit, Delete and a run history (Running/Succeeded/Failed).
- Trigger types: Schedule, Slack, GitHub (PR, review, CI), Teams, Linear, Sentry, PagerDuty, Bot email, Gmail, Webhook (POST with a Bearer key and optional JSON body) and "watch an app or page" (polled every 10–15 minutes).
- Limits: 8 triggers per routine, 200 runs/hour per routine, 300/hour overall. Routines auto-pause after a long absence.

**Approvals and security.** [approvals](https://docs.grok.com/grok-bot/approvals-security-and-privacy), [vault](https://docs.grok.com/grok-bot/vault)

- Auto Review is on by default and checks commands, app use and computer use.
- Custom rules are plain-language, each either "Allow automatically" or "Ask first" (Ask wins). Limit is 20 of each, 1,000 characters each; admin rules are locked.
- Approval cards offer Allow once, Always allow (saves a rule) or Deny. Cards from background work expire after 30 minutes, and a new message closes open cards.
- Local-computer execution is set per desktop: Ask every time (default), Always allow or Never allow.
- Vault is write-only (logins, cards, contact info). Credential order is Vault, then password manager, then a Secure Form whose values go into the page and never into the transcript.
- "Take over" then "I'm done" handles SSO, CAPTCHA and passkeys.

**Chat.** [chat](https://docs.grok.com/grok-bot/chat-and-collaboration)

- A new message redirects the current turn; "Stop now" ends it. No pause/resume control is documented.
- Rich elements: editable email/Slack draft cards (Send/Discard), questions and forms, product, order, hotel and phone-call cards, voice memos and voice chat.
- Group chats hold 2–6 Bots with @mentions; approvals and secrets never appear in groups. Bot-to-Bot handoffs are asynchronous and text-only.

**Integrations.** A "Connect apps" marketplace with per-tool enable/disable, custom MCP servers, and multi-account switching. Coding work is handed to Grok Build cloud agents.

**Usage and notifications.** [settings](https://docs.grok.com/grok-bot/settings-and-notifications)

- Usage shows a weekly percentage with reset time, a chart by Bot or by source, credits and auto top-up.
- Notifications are a per-Bot switch. Desktop gets them first; the phone is notified about 3 minutes later if a Bot still needs input.
- Sidebar states are "Needs attention", "Unread activity" and working.

**Not documented:** sessions, compaction, forking, worktrees.

## 2. OpenBot (source-available, local-first)

**What it is.** A desktop workspace for persistent agent teams on macOS, Windows and Linux, with iOS/Android apps, a web client, a Chrome extension and a self-hosted server. The licence is PolyForm Noncommercial (Apache-2.0 up to 0.1.11), so it is not OSI open source. [site](https://openbot.run/pt), [repo](https://github.com/nightly-labs/openbot)

**Stack.** [README](https://raw.githubusercontent.com/nightly-labs/openbot/main/README.md)

- Electron with a sandboxed SolidJS renderer, Bun and Node 24.
- SQLite at `userData/openbot.db`, used as an event log with read projections.
- A typed preload API (`window.openbot`).
- Remote clients connect over WebRTC with a TURN fallback, paired by QR code.
- The account API runs on Cloudflare Workers with D1.

**Agents.** [agents.md](https://raw.githubusercontent.com/nightly-labs/openbot/main/docs/architecture/agents.md)

- Each agent has a workspace at `~/OpenBot/Agents/<id>` plus `~/OpenBot/Shared`.
- Settings: instructions, avatar, model, reasoning level, browser profile, notifications, `taskLimit` (1–4), `allowAutomation` and backup models.
- One stable local conversation survives provider switches; the new provider receives a handoff summary.
- Skills are `SKILL.md` folders copied to both `.agents/skills` and `.claude/skills`. Agents manage them with `create_skill` and `revise_skill` (versioned).

**Sessions.**

- The main chat plus side threads ("tasks"), each with its own provider thread and queue.
- "Branch from here" forks a finished turn into a side thread. Closing a thread archives it; sending to it restores it.
- FIFO queues are crash-safe (`resumePendingRuns`). Hold reasons include `task-limit`, `usage-limit`, `agent-busy` and `pending-runtime`.
- Auto-compaction triggers at 80% of the reported context window (Codex); no fixed window is assumed. [providers.md](https://raw.githubusercontent.com/nightly-labs/openbot/main/docs/architecture/providers.md)

**Routines and workflows.** [webhooks.md](https://raw.githubusercontent.com/nightly-labs/openbot/main/docs/webhooks.md)

- Routine triggers are schedule, webhook, manual, script and test.
- A check script (60 s limit, no shell) can print `{"wakeAgent": false}` to skip the model turn. `[[no-update]]` marks a quiet run.
- Each run is an ephemeral session with a handoff of up to 8,000 characters.
- Webhooks use a per-routine URL with HMAC-SHA256 or Standard Webhooks signatures, delivery-ID dedup for 7 days, and JSON Pointer filters. They return 503 when the host is offline, with no buffering.
- Workflows are graphs of agent, model, condition, approval and output steps, with schedule/webhook/GitHub/Discord/Telegram/Slack triggers and 50 saved versions.

**Channels.** [channels](https://raw.githubusercontent.com/nightly-labs/openbot/main/docs/architecture/channels-and-messaging.md)

- A lead agent routes requests; @mentions bypass routing.
- Tools: `channel_assign`, `channel_transfer`, `channel_reply`, `channel_result`, `channel_cancel`.
- Limits: 8 automatic assignments per request, 2 active per channel.
- Controls: Stop, Continue, Reassign, Cancel.

**Providers.**

- It drives CLIs using their existing logins: Codex App Server (ChatGPT plan), Claude Agent SDK, Grok, Gemini/Antigravity, and Cursor, Cline, Copilot, Kimi, Devin and others over ACP. It also supports custom ACP agents, OpenAI-compatible endpoints, Ollama and LM Studio.
- CLIs are downloaded and pinned (`native-runtime.lock.json`).
- Models come from each CLI's `model/list`. Effort is parsed from model IDs or taken from the catalog. Auth is confirmed by a successful session probe, never by install alone.
- Fallback models take over after usage-limit, rate-limit, billing, auth or timeout failures, and the chat shows a note.
- Vision/tool capability flags are **not documented** in what I read.

**Integrations.** [skills-and-plugins.md](https://raw.githubusercontent.com/nightly-labs/openbot/main/docs/architecture/skills-and-plugins.md)

- MCP servers live in SQLite and are passed to each provider at session start; no provider config files are written (Claude runs with `strictMcpConfig`).
- A plugin is an MCP server plus skills plus listing text, from a static JSON catalog refreshed every 30 minutes.
- GitHub uses the device flow.
- It can import a Grok Bot export.

**Rich chat and browser.**

- `ask_ui` question cards, `acknowledge_request` plan cards, `html_render` visual replies, and browser takeover cards.
- The embedded browser runs in a separate sandboxed session with shared, per-agent or named profiles.
- Computer use is via a bundled `cua-driver`.
- Attachments: 100 MB per file, 10 per message.

**Security.** [SECURITY.md](https://raw.githubusercontent.com/nightly-labs/openbot/main/SECURITY.md)

- Agents run with `danger-full-access` and `approvalPolicy: never` after first-launch consent; this is explicitly not a security boundary.
- Approvals exist only for MCP changes, `delete_workflow` and workflow approval nodes.
- Keys are encrypted with `safeStorage`; only a status (`missing`/`saved`/`unreadable`) crosses IPC.
- `request_api_key` opens a form to save a key for all agents or one. 1Password and Bitwarden are supported for browser fills.

**Usage and notifications.**

- The Usage page compares plan cost with API prices ("savings"). [changelog](https://openbot.run/changelog)
- Notifications fire on finish, error or waiting for input/approval/takeover. They are suppressed while you are active and go to the phone after 30 seconds.

## 3. Orca (MIT, coding-focused)

**What it is.** An "agent IDE" that runs CLI coding agents in parallel, each in its own git worktree, on macOS, Windows and Linux with iOS/Android companions. MIT licensed, by Stably AI. [site](https://orca.dev/), [repo](https://github.com/stablyai/orca)

**Stack.** Electron 45, React 19, Tailwind, zustand, xterm.js with node-pty, Monaco, Tiptap, `ssh2`, `@anthropic-ai/claude-agent-sdk` and the MCP SDK. No SQLite appears in the manifest. [package.json](https://raw.githubusercontent.com/stablyai/orca/main/package.json)

**Agents and sessions.** [agents-sessions](https://orca.dev/docs/model/agents-sessions), [native chat](https://orca.dev/docs/agents/native-chat), [hibernation](https://orca.dev/docs/agents/hibernation)

- Orca supplies no models. A session is one CLI agent in one terminal in one worktree.
- State comes from terminal OSC titles plus agent hooks: working (spinner), waiting on you (amber), done (green), failed (red), idle (grey).
- Agents can open as Chat or Terminal. Model and effort pills appear only when the agent exposes them, and effort choices depend on the model.
- Permission modes are Manual, Auto or Yolo (Auto only for Claude and Codex); existing chats keep their mode. The agents-sessions page says agents launch with full-autonomy flags, on the reasoning that the worktree is the sandbox.
- Enter queues a follow-up; Cmd/Ctrl+Enter steers the running turn. Queues survive restart and pause after a failed turn.
- "Fork from this response" and `/fork`; `/compact` and `/clear`; Resume in New Chat or Terminal; "Hand off to agent"; auto-continue after a usage reset.
- Question cards (answerable by number key) remain as receipts.
- Hibernation (experimental) sleeps idle resumable agents after 30 minutes and relaunches with `claude --resume <id>` or similar.

**Worktrees.** [worktrees](https://orca.dev/docs/model/worktrees)

- The create dialog takes a task name, a start-from ref and an optional GitHub/Linear/Jira/GitLab link; the fetch and `git worktree add` run in the background.
- `orca.yaml` `sharedDirectories` and `.worktreeinclude` bring gitignored files into new worktrees.
- Setup and archive scripts, plus optional auto-cleanup rules.

**Status bar (bottom).** [usage tracking](https://orca.dev/docs/agents/usage-tracking), [settings](https://orca.dev/docs/settings)

- Items are individually toggleable.
- **Usage segment:** per-provider chips for the active account, with percentages for 5-hour, daily, weekly and model-specific weekly windows, time to reset, and a warning chip past 80%.
  - Compact mode shows the tightest window per provider; Detailed shows full bars.
  - Display is % used or % remaining.
  - Narrow windows collapse chips to "+N".
  - Clicking opens a Usage popover sorted tightest-first, with credit balances, the account switcher and "Use reset".
  - Row states: "Loading usage…", "not signed in", "Usage unavailable".
- **Resource Manager:** CPU, memory, sessions, daemon controls, workspace disk scans.
- **Caffeinate:** keep-awake On, Agent or Off.
- **Agent activity** is shown inline.
- **Inference** from homepage screenshots: host counts and an access mode also appear.
- Claude usage is polled from `api.anthropic.com/api/oauth/usage` using the CLI login, about every 15 minutes while focused; the fallback is Claude Code status-line data.
- Estimated cost comes from a local price table, labelled non-authoritative.

**Accounts.** Multiple saved Claude and Codex accounts, each an isolated sign-in with its own config folder. Switching applies to new sessions; automatic switching on a usage limit is opt-in.

**Git.** [github](https://orca.dev/docs/review/github)

- Inline diff comments are sent back to the agent; commit messages and PRs are drafted from the diff.
- PR status, checks with inline logs, "Fix broken checks" (failed check names and links go to an agent), review-thread replies and reactions, auto-merge, and stacked PRs.
- GitHub and GitLab issue drawer, with worktree creation from an issue; Linear and Jira drawers.
- Bitbucket, Azure DevOps and Gitea are partly supported. GitHub auth appears to use `gh` (**inference**).

**Automations.** Schedules use presets, cron or restricted RRULE, with a timezone and an optional `--precheck` command (non-zero exit skips the run). Each run uses a fresh terminal or `--reuse-session`, and there is a run history. [automations](https://orca.dev/docs/cli/automations)

**Orchestration (experimental).** Built on Run, Task, Dispatch and decision gates via the CLI (`worker-start`, `send`, `ask`, `check`, `worker_done`). Task states are pending, ready, dispatched, completed, failed, blocked; nested depth defaults to 4. [orchestration](https://orca.dev/docs/cli/orchestration)

**Bots.** A bot is a folder with `MEMORY.md` (the README also names `SOUL.md`). Triggers come from Slack, GitHub, Linear or a schedule; code work spawns a worker in a new worktree; a "Needs you" queue holds decisions. [bots](https://orca.dev/docs/bots)

**MCP.** Servers are added once per host and scoped per agent, workspace and repo. Existing agent configs can be moved or copied in, and one process can be shared across agents. [mcp](https://orca.dev/docs/agents/mcp-servers)

**Secrets.** Device secrets are encrypted via keychain or `safeStorage`, bound per host, and injected into the child process environment with no `.env` files. AWS Secrets Manager and 1Password are resolved through their CLIs. [secrets](https://orca.dev/docs/model/secrets-and-environment)

**Notifications.** A header bell with unread items across worktrees, a Dock badge, per-category system/sound/chip settings, per-workspace mute, and mobile push. [notifications](https://orca.dev/docs/notifications)

**Other.** Per-worktree browser with Design Mode, computer use, SSH and remote servers, dictation, plugins, and a folder-trust prompt on first use of a repo.

## Caveats

- The two Orca pages disagree on default permissions (full-autonomy launch flags versus a Manual/Auto/Yolo setting). Treat the setting as current and the flags as how Yolo is implemented (**inference**).
- OpenBot's docs state the open side-thread limit as both 8 and 50.
- Grok Bot has no documented session, compaction or model-capability logic, so Koda's logic there must come from OpenBot and Orca.
