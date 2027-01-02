# Koda product spec: the screens

Koda is a desktop workspace where one person directs a team of AI agents: talks to them, hands them
work, schedules routines, reviews their code and keeps an eye on cost.

This spec describes **what every screen shows and how it behaves**. Where the data comes from, and
what happens behind a button, is in the logic spec: [logic/L00-overview.md](./logic/L00-overview.md).
Where the two differ, the logic spec is right. In the desktop app the screens read the Core. The
browser preview (`pnpm dev:web`) and the UI tests run on a mock of it with sample data
(`src/renderer/src/mocks`).

| #   | Area                                                   | File                                               |
| --- | ------------------------------------------------------ | -------------------------------------------------- |
| 01  | Shell: window, title bar, tabs, panels                 | [01-shell.md](./01-shell.md)                       |
| 02  | Sidebar                                                | [02-sidebar.md](./02-sidebar.md)                   |
| 03  | Status bar                                             | [03-statusbar.md](./03-statusbar.md)               |
| 04  | Chat, composer and rich blocks                         | [04-chat.md](./04-chat.md)                         |
| 05  | Agents: gallery, creation, editor, home panel          | [05-agents.md](./05-agents.md)                     |
| 06  | Tasks                                                  | [06-tasks.md](./06-tasks.md)                       |
| 07  | Automations                                            | [07-automations.md](./07-automations.md)           |
| 08  | Quick search                                           | [08-search.md](./08-search.md)                     |
| 09  | Integrations                                           | [09-integrations.md](./09-integrations.md)         |
| 10  | Providers and models                                   | [10-providers.md](./10-providers.md)               |
| 11  | Code: changes, diffs, pull requests, issues, pipelines | [11-code.md](./11-code.md)                         |
| 12  | Reports                                                | [12-reports.md](./12-reports.md)                   |
| 13  | Settings                                               | [13-settings.md](./13-settings.md)                 |
| 14  | Inbox, onboarding, feedback                            | [14-inbox-onboarding.md](./14-inbox-onboarding.md) |
| 15  | Home: the start screen                                 | [15-home.md](./15-home.md)                         |
| 16  | Permissions of the system and their guide              | [16-permissions.md](./16-permissions.md)           |

Visual language, tokens, components and mascots: [../design-system.md](../design-system.md).

## Vocabulary

- **Agent** — a named teammate with a mascot, a role, instructions, a model, memory, knowledge,
  tools, skills and routines. The seven agents of the sample data: Nova (team lead), Rune (builder), Echo
  (research), Juno (reviewer), Pixel (design), Sage (docs), Bolt (CI watch).
- **Conversation** — a direct chat with one agent (`dm`), a **channel** with several agents and a
  lead who routes requests, or a coding **session** inside a project worktree.
- **Project** — a git repository; it has **worktrees** (branches checked out side by side), each
  with sessions, changes and optionally a pull request.
- **Task** — a unit of work with a status, an assignee agent and a history.
- **Routine** — an instruction one agent runs on a trigger (part of the agent).
  **Automation** — the same idea at workspace level, with run history and a destination.
- **Needs you** — anything blocked on a human decision. It is the most important state in the
  product and is always amber, always reachable in one click.

## States every screen must handle

Loading (skeleton shaped like the content) · empty (mascot + one line + one action) · populated ·
overflow (long names truncate with a tooltip; long lists scroll inside their panel, never the window)
· narrow window (down to 960×600).

## What every screen has to meet

1. Every route in `e2e/routes.ts` renders with no console errors in both themes and both languages.
2. No literal colors or untranslated strings in feature code.
3. Keyboard: every action reachable; focus visible; `Esc` closes the topmost overlay.
4. Motion follows the tokens and disappears under reduced motion.
5. Screens match this spec and feel coherent with each other: same header, same row heights, same
   badges, same empty states.
