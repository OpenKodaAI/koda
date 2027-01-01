<p align="center">
  <img src="src/renderer/src/assets/koda.svg" alt="" width="96" />
</p>

<h1 align="center">Koda</h1>

<p align="center">
  <strong>One calm window for working with a team of AI agents.</strong><br />
  Chat with them, hand them tasks, schedule automations, review their code and watch what they cost.
</p>

<p align="center">
  <a href="https://github.com/OpenKodaAI/koda/actions/workflows/ci.yml"><img src="https://github.com/OpenKodaAI/koda/actions/workflows/ci.yml/badge.svg" alt="CI status" /></a>
  <img src="https://img.shields.io/badge/license-MIT-08C?style=flat" alt="License: MIT" />
  <img src="https://img.shields.io/badge/macOS%20%7C%20Windows%20%7C%20Linux-4493F8?style=flat" alt="Platforms: macOS, Windows and Linux" />
  <img src="https://img.shields.io/badge/Electron-45-2B2E3A?style=flat&logo=electron&logoColor=9FEAF9" alt="Electron 45" />
  <img src="https://img.shields.io/badge/React-19-20232A?style=flat&logo=react&logoColor=61DAFB" alt="React 19" />
  <img src="https://img.shields.io/badge/languages-English%20%7C%20Portugu%C3%AAs-555?style=flat" alt="Languages: English and Portuguese" />
</p>

<p align="center">
  <a href="#features">Features</a> ·
  <a href="#run-it">Run it</a> ·
  <a href="#how-it-is-built">How it is built</a> ·
  <a href="#roadmap">Roadmap</a> ·
  <a href="#contributing">Contributing</a>
</p>

<p align="center">
  <img src="docs/screenshots/home-dark.png" alt="Koda home: one line to ask anything, the team with what each agent is doing, then tasks and code" />
</p>

> **No release yet.** The desktop app works from a build of your own: everything below runs on
> real data and stays on your computer. What is missing is what only real accounts and machines can
> show, so read [what was not tested](#what-was-not-tested) first. The screenshots and the browser
> preview use sample data.

## What is Koda

Koda is an open source desktop app for macOS, Windows and Linux where AI agents are teammates, not a chat
box. Each agent has a name, a face, a role, a model, tools and memory. You talk to them in direct
messages and channels, give them tasks on a board, let them run on a schedule, and review what
they did — code, pull requests, pipelines and spend — without leaving the window.

It is designed to stay calm when a lot is happening: one surface, no boxes in boxes, colour only for
state, and agents whose mascots show at a glance who is thinking, working, waiting on you or done. The
design system follows [Nocthly](https://github.com/ryan-mf-eloy/nocthly) (MIT).

## The first two minutes

1. Meet your team: tap who starts with you.
2. Connect a model. What Koda finds on this computer (a signed-in CLI, Ollama) takes one press. Else paste a
   key or an address: Koda knows whose it is and tries it at once.
3. Open Koda and say hello.

Language and theme come from your system. Everything else can wait: other providers, integrations,
phones and hosts are in the settings, and what few people change is folded away.

<p align="center">
  <img src="docs/screenshots/welcome-dark.png" alt="The first screen: choose the team that starts with you" width="49%" />
  <img src="docs/screenshots/settings-appearance-dark.png" alt="Settings: twelve pages, one surface" width="49%" />
</p>

## Features

### A home that reads in ten seconds

One line asks the team anything. Under it: who needs you, who is working, which tasks are waiting and
which pull requests are red — no cards. Today's cost and the tightest provider limit sit in the status bar.

<p align="center">
  <img src="docs/screenshots/home-light.png" alt="Home in the light theme" width="49%" />
  <img src="docs/screenshots/home-dark-pt-BR.png" alt="Home in Portuguese" width="49%" />
</p>

### Chat with agents, alone or in channels

Direct messages, channels with several agents and code sessions. Mention an agent with `@` and it
appears with its mascot. Thinking and tool calls collapse into one line you can open; approvals and
questions wait in a raised card above the composer. Pick the model and the reasoning effort per conversation.

<p align="center">
  <img src="docs/media/chat.gif" alt="Sending a message that mentions another agent and watching the reply" />
</p>

<p align="center">
  <img src="docs/screenshots/chat-channel-dark.png" alt="A channel with four agents" width="49%" />
  <img src="docs/screenshots/chat-model-effort-light.png" alt="Model and effort picker in the composer" width="49%" />
</p>

### Rich answers, not walls of text

Agents answer with blocks: code and diffs, tables and charts, link previews, files and images,
decision boxes, forms, task and pull request cards, sources and plans.

<p align="center">
  <img src="docs/screenshots/chat-rich-dark.png" alt="Rich chat blocks: decision, files, charts" width="49%" />
  <img src="docs/screenshots/chat-session-dark.png" alt="A code session with a worker's steps" width="49%" />
</p>

### Build an agent in a minute

Say in a sentence what it does. Koda gives it a face and a name, writes its instructions and picks the
model, the tools and the skills; each is one line on the same page, to open only if you want to change it.
What it should know can be files, a page or a repository (one field knows which), or sources such as
Google Drive, Dropbox, Notion, Confluence, GitHub, OneDrive and SharePoint.

<p align="center">
  <img src="docs/media/agent.gif" alt="Creating an agent: a face, one sentence, the model, done" />
</p>

<p align="center">
  <img src="docs/screenshots/model-select-dark.png" alt="Model picker grouped by provider" width="49%" />
  <img src="docs/screenshots/agent-knowledge-dark.png" alt="Knowledge: files, links and connected sources" width="49%" />
</p>

Every agent then has its own page: instructions, model, memory, knowledge, tools, skills,
routines, artifacts, permissions and activity.

<p align="center">
  <img src="docs/screenshots/agents-dark.png" alt="The team" width="49%" />
  <img src="docs/screenshots/agent-editor-dark.png" alt="An agent's settings" width="49%" />
</p>

### Tasks with a workflow you define

A board and a list grouped by what needs you. Tasks link to the conversation, the pull request and
the agent working on them. The workflow is yours: states, transitions and automations such as
"when the pull request is approved, move to Done".

<p align="center">
  <img src="docs/media/tasks.gif" alt="Moving a task and opening its detail" />
</p>

<p align="center">
  <img src="docs/screenshots/tasks-light.png" alt="Tasks board in the light theme" width="49%" />
  <img src="docs/screenshots/tasks-workflow-dark.png" alt="Workflow editor" width="49%" />
</p>

### Automations

Give an agent a standing instruction and a trigger: a schedule, an event or a webhook. Instructions
can mention other agents, load skills and use variables such as `{{last_run}}`.

<p align="center">
  <img src="docs/screenshots/automation-mentions-dark.png" alt="An automation whose instructions mention agents and a skill" width="49%" />
  <img src="docs/screenshots/automations-dark.png" alt="All automations with their last runs" width="49%" />
</p>

### Code, pull requests and pipelines

Review staged and unstaged files in a unified or split diff. When you add a local Git project,
check its folder and configuration before granting trust. Setup and archive scripts need
separate approval. A terminal runs commands with your own permissions.

Choose the Git profile for each project to set the commit author. If you want signed commits,
configure SSH or GPG signing in that profile. Connect a matching account to work with pull
requests, reviews and pipelines. The available actions depend on the service and account.

Open a failed pipeline to ask the configured agent for an explanation. When Koda detects
a new attempt or an account change, it clears the previous explanation from the view.
You can request a new one if the pipeline fails again.

<p align="center">
  <img src="docs/screenshots/code-changes-dark.png" alt="Changes with a diff" width="49%" />
  <img src="docs/screenshots/code-pull-dark.png" alt="A pull request with checks" width="49%" />
</p>
<p align="center">
  <img src="docs/screenshots/code-git-profile-dark.png" alt="Choosing the Git profile for a project" width="49%" />
  <img src="docs/screenshots/code-pipelines-dark.png" alt="Pipelines" width="49%" />
</p>

### Integrations and providers

Connect accounts and choose which agents can use each integration. For an MCP server, review
the launch command or URL, approve the configuration and preview its tools before
enabling it. Imported servers start disabled. The card of a service lists the ways to connect it,
and some sign-ins need an app that you register at the service.

In a chat, open **Add files and more → From MCP** to choose a prompt or a resource
from a running server. You can edit the inserted text or remove the attachment before
you send. If access to an interactive result ends, the conversation keeps its text.

Choose a model from Anthropic, OpenAI, Google, xAI, OpenRouter, Mistral, DeepSeek
or a local Ollama instance. Set defaults per role.

<p align="center">
  <img src="docs/screenshots/integrations-dark.png" alt="Integrations catalog" width="49%" />
  <img src="docs/screenshots/providers-defaults-dark.png" alt="Default model and effort per role" width="49%" />
</p>

You can also run an agent through a supported local CLI. Open **Settings → Labs → Agent CLIs**,
review the notice, then choose the installation and account. Check the listed permissions
before you start a session. The actions Koda can approve or restrict depend on the runtime.
The browser preview simulates sign-in and terminal output.

### Know what it costs

Tokens and cost over time, by model, agent and project, next to your plan limits. The status bar
keeps provider usage and today's spend in view.

<p align="center">
  <img src="docs/screenshots/reports-dark.png" alt="Reports" width="49%" />
  <img src="docs/screenshots/reports-light.png" alt="Reports in the light theme" width="49%" />
</p>

### On your phone

Open Koda on your phone over the local network, Tailscale, a tunnel or a [relay](packages/relay) that
you run yourself. Pair the phone with a code, choose what it may do, and answer approvals from there.
The connection has its own encryption, which a relay cannot read.

### On other computers

Add a computer that you reach over SSH and let an agent work there, with nothing installed on it. Or
install Koda's own service on it: the agent then goes on when your desktop is off, within limits of
money and time that you set. Linux, macOS and Windows can be hosts.

### A browser and a screen for agents (experimental)

An agent can use a browser with a profile of its own, and your screen after you allow it. Fill a password
yourself or let Koda do it: the agent never reads it. A shortcut and a button on the screen stop
everything at once.

### Fast to move around

`Ctrl/⌘ K` finds agents, conversations, tasks, files, settings and commands.

<p align="center">
  <img src="docs/media/search.gif" alt="Quick search jumping to Reports" />
</p>

### Dark, light, English, Portuguese

Two themes and two languages, switchable at any time. Reduced motion is respected, from the system
or from the app's own setting.

<p align="center">
  <img src="docs/media/theme.gif" alt="Switching to the light theme and to Portuguese" />
</p>

More screens in [`docs/screenshots/`](docs/screenshots).

## Run it

| To use Koda | You need                                                          |
| ----------- | ----------------------------------------------------------------- |
| macOS       | macOS 13 or newer, on Apple silicon or Intel                      |
| Windows     | Windows 10 22H2 or newer, x64 or ARM64                            |
| Linux       | The libraries of Ubuntu 22.04 or newer (glibc 2.35), x64 or ARM64 |
| To build it | Node 22 or newer and pnpm 10 or newer                             |

Commands of agents run in a sandbox on macOS and Linux. On Linux it needs `bubblewrap` and `socat`, which
`apt` installs with the `deb`. Without them Koda refuses such commands until you decide otherwise in the settings. Ubuntu 23.10 and later
also want a profile, which the `deb` brings ([more](docs/linux-sandbox.md)). Windows has no sandbox for
them: an approved command there has your own rights, and the card says so.

```bash
pnpm install
```

```bash
pnpm dev:web   # in the browser, fastest way to look around
```

```bash
pnpm dev       # as a desktop app (Electron)
```

```bash
pnpm package   # an installer for this computer, without a signature, in release/
```

Desktop setup offers a local vault and model connections. Enter credentials only through
the application's secure input. Calls to a configured cloud provider can incur charges.
For a tour without a provider account, use the browser preview.

The browser preview accepts `?theme=light`, `?lang=pt-BR` and `?live=off` (freezes
the activity simulator and clocks), for example `http://localhost:5173/?theme=light&lang=pt-BR#/home`.

| Route                   | What you see                                 |
| ----------------------- | -------------------------------------------- |
| `#/home`                | Team, tasks and Git at a glance              |
| `#/chat/launch`         | A channel with several agents                |
| `#/chat/dm-rune`        | A direct message with rich blocks            |
| `#/agents/new`          | The agent creation flow                      |
| `#/tasks`               | Board, list and workflow                     |
| `#/automations`         | Automations and their runs                   |
| `#/code/acme-web/pulls` | Pull requests, changes, issues and pipelines |
| `#/integrations`        | Integration catalog                          |
| `#/providers`           | Providers, models and defaults               |
| `#/reports`             | Tokens and cost                              |
| `#/_ds`                 | The design system gallery                    |

## How it is built

| Layer         | Choice                                                                             |
| ------------- | ---------------------------------------------------------------------------------- |
| Shell         | Electron 45 with electron-vite; the renderer also runs alone in a browser          |
| UI            | React 19, TypeScript (strict), Vite 8                                              |
| Core          | Node ESM in an Electron utility process, with a headless entry for testing         |
| Storage       | SQLite, WAL, FTS5 and versioned SQL migrations                                     |
| API           | Contract-first oRPC over a MessagePort on desktop, Zod validation at each boundary |
| Styling       | Tailwind CSS v4 on top of CSS-variable design tokens                               |
| Primitives    | Radix UI, cmdk, Motion, lucide icons                                               |
| State         | Zustand for interface state; data comes through a `services` layer                 |
| Languages     | i18next, English and Brazilian Portuguese with key parity checked by tests         |
| Quality gates | ESLint with module boundaries, Prettier, Vitest, Playwright and axe                |

The code is split so that many people (and agents) can work in parallel without stepping on each
other. Imports only go downwards, and the linter enforces it:

```text
app  →  features  →  design-system  →  shared  →  domain
```

```text
src/
  contracts/       RPC schemas, event types and error catalogue
  core/            domain logic, persistence, provider connections and agent runs
  main/            Electron main process
  preload/         typed bridge
  renderer/src/
    app/           shell, routes, providers
    features/      chat, agents, tasks, automations, code, reports, settings…
    design-system/ tokens, primitives, mascots, charts, brands, motion
    shared/        i18n, hooks, stores used by more than one feature
    services/      queries, commands, streams and transport adapters
    mocks/         typed, realistic fixtures
    domain/        plain types
e2e/               Playwright: smoke, accessibility, flows
docs/              product spec, design system, architecture, decisions
```

The renderer uses typed queries, commands and streams. On desktop the Core owns data and
provider calls. The browser preview supplies fixtures through the mock transport.

The Core indexes local knowledge and agent memories. Text search works without
the optional embedding model. A provider model sends the selected text to that
provider for indexing and retrieval. Review the estimate and workspace budget
before enabling it. Keep document reading and embedding permissions separate.
See the [local inference measurements](docs/testing/verify-log.md#m4)
and [frame isolation checks](docs/testing/frame-isolation.md).

The [integration evidence](docs/research/integrations/verification.md) records what
the public endpoints advertise. `pnpm check:integrations` compares the offline snapshot.
Use `pnpm check:integrations --live` for a network check without signing in.
Neither command connects a personal account. The project's OAuth client metadata
URL remains unset until the maintainers select its domain. After reviewing
that URL, maintainers can [generate and check the public document](docs/spec/logic/L16-integrations-accounts.md#53-cimd-document-and-pre-registered-clients)
locally. Generating a file leaves publication and issuer registration separate.

Contract and Electron tests build the app in test mode and use disposable profiles.
Their startup, crash and scripted-model controls are absent from production RPCs.
Run `pnpm build` again after these suites before inspecting a release bundle.

Read more:

- [Product spec](docs/spec/README.md) — one document per area, with states and acceptance criteria
- [Design system](docs/design-system.md) — tokens, primitives, mascots, brands, do and don't
- [Architecture](docs/architecture.md) and [decisions](docs/adr/0001-foundations.md)

## Develop

```bash
pnpm check        # types, module boundaries, coverage regression check and unit tests
pnpm spec:coverage --report  # acceptance criteria, including remaining work
pnpm test:contract:real     # mock and headless Core against the same RPC contract
```

```bash
pnpm e2e          # browser flows including accessibility checks
pnpm e2e:electron # desktop with a disposable profile (use xvfb-run -a on headless Linux)
```

```bash
pnpm screenshots  # capture every screen for visual review
```

```bash
pnpm build        # main, Core, preload and renderer
```

## Roadmap

- [x] The interface: shell, chat, agents, tasks, automations, code, reports and settings, in two
      themes and two languages, with accessibility checks in CI
- [x] Local database, vault, provider connections, model catalogue and model selection
- [x] Chat, tools, approvals, sandbox, recovery and usage records
- [x] Memory, skills, knowledge, uploads and context compaction
- [x] MCP servers, OAuth, several accounts for each service and access per agent
- [x] Git projects, worktrees, pull requests, issues, pipelines, terminals and agent CLIs
- [x] Tasks, channels, automations, webhooks and chat bridges, reports and budgets
- [x] Browser and screen for agents (experimental), phones and computers over SSH
- [x] Packages for six targets, updates, diagnostics and the workflows of a release
- [ ] The checks on real machines and accounts below
- [ ] The first signed release

### What was not tested

Automated tests cover the acceptance criteria of the [logic documents](docs/spec/logic/L00-overview.md) on hosted
Linux, macOS and Windows machines, with local stand-ins for every vendor. These wait for people:

- a real account at a model provider or a service,
- a phone, a public relay, and a Mac or a Windows 11 computer as a host,
- the permissions for screen and input on macOS and Windows, and Wayland,
- signed installers, an update of an installed app, and the warnings of the systems for unsigned ones,
- VoiceOver and NVDA.

The [manual checklist](docs/testing/manual-checklist.md) has the steps for each.

## Contributing

Contributions are welcome. Start with [CONTRIBUTING.md](./CONTRIBUTING.md): it has the commands,
the folder map, the boundary rules and step-by-step notes for adding a component, a feature or a
screen. A good first step is to run `pnpm dev:web`, open `#/_ds` and look around.

## License

[MIT](./LICENSE).

Bundled third-party artwork: AI provider and model logos from
[@lobehub/icons-static-svg](https://github.com/lobehub/lobe-icons) (MIT); integration logos from
[SVG Logos](https://github.com/gilbarbara/logos) (CC0-1.0), [svgl](https://github.com/pheralb/svgl)
(MIT) and [simple-icons](https://github.com/simple-icons/simple-icons) (CC0-1.0); the Slack mark
also from [devicon](https://github.com/devicons/devicon) (MIT). Product names and logos are
trademarks of their respective owners, used only to identify the services Koda connects to. The
agent mascots are original to this project.
