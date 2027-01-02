# Architecture

## Processes

| Process  | Path                         | Responsibility                                                                                                                 |
| -------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Main     | `src/main`                   | Window, isolated renderer session, CSP, approved image transport, local deep links, single-instance lock and Core supervision. |
| Core     | `src/core`                   | All data and work, in an Electron `utilityProcess` (`out/main/core.js`) or headless under Node (`out/main/core-cli.js`).       |
| PTY host | `src/core/host/pty-entry.ts` | Holds the terminals, so their output is never parsed in the Core.                                                              |
| Driver   | `src/driver`                 | Types and clicks for an agent that may use the screen. It ends with its pipe.                                                  |
| Preload  | `src/preload`                | Exposes the platform, a Core port request, quit and the pending-answer flush callback on `window.koda`.                        |
| Renderer | `src/renderer`               | The whole UI. Also runs as a plain web app (`pnpm dev:web`) on mock data.                                                      |

The renderer never touches Node APIs. It reaches the Core over a `MessagePort` that main hands it
(one `MessageChannelMain` per window and Core start); main brokers ports but never sits on the data
path. The wire protocol is oRPC, contract-first (`src/contracts/rpc`). See
`docs/spec/logic/L01-core-process-ipc.md` and ADR 0002.

```
renderer ──MessagePort (oRPC)──▶ Core (utilityProcess) ──▶ SQLite (better-sqlite3, WAL)
    ▲                               ▲
    └── preload ◀── main (supervisor: fork, restart with backoff, hand ports) ─┘
```

Application procedures share one wire contract. Test builds register a separate extension
for the scripted provider and crash injection. Router discovery, capabilities, metadata
and renderer entries follow the selected build. See [ADR 0024](adr/0024-release-procedures.md).

Main selects named variables for the Core. A dedicated host reads its private configuration
once and then limits the environment inherited by library helpers. Explicit spawns still
use the environment of their individual consumer. See
[ADR 0025](adr/0025-inherited-helper-environment.md).

## Core layout (`src/core`)

| Folder                                                          | Holds                                                                                                                               |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `kernel/`                                                       | clock (real + fake), ids (prefixed ULIDs), logger with redaction, event bus, errors, paths, config                                  |
| `db/`                                                           | writer connection and pragmas, data-dir lock, migration runner + embedded migrations, change feed, settings, events                 |
| `api/`                                                          | `compose.ts` (boot and wiring from injected ports), the oRPC router, interceptor (access, errors), in-process and port servers      |
| `secrets/`, `storage/`                                          | Vault, signed permissions, backup, restore and data lifecycle                                                                       |
| `catalogue/`, `providers/`, `provider-net/`, `model-policy/`    | Model inventory, connections, request routing and guarded network access                                                            |
| `agents/`, `engine/`, `runtimes/`, `context/`                   | Agent configuration, session history, scheduler, native and CLI runtimes, prompt assembly                                           |
| `code/`, `forge/`, `terminals/`                                 | Local repositories, worktrees, Git profiles, checkpoints, reviews, pipeline jobs and terminal sessions                              |
| `guardrails/`, `tools/`, `workspace/`, `sandbox/`, `processes/` | Decisions on validated arguments, approvals, file access, confinement and process lifetime                                          |
| `mcp/`                                                          | Server lifecycle, OAuth, SDK sessions, reviewed inventories, elicitation and app frames                                             |
| `integrations/`                                                 | Catalogue, account lifetimes, connection methods, grants, host selection and native tools                                           |
| `memory/`, `knowledge/`, `skills/`                              | Local retrieval, document ingestion and versioned agent instructions                                                                |
| `speech/`                                                       | Dictation on this computer: the download of its model and the worker that runs it                                                   |
| `uploads/`, `artifacts/`                                        | Pending upload ownership, attachment conversion, agent output and frame snapshots                                                   |
| `work/`                                                         | Tasks and workflow, task sources, automations, the webhook listener, chat bridges and routines, one folder each                     |
| `usage/`, `status/`                                             | Call ledger with its projections and reports, the status bar and the list of sync jobs                                              |
| `inbox/`, `notifications/`, `search/`                           | What waits for a person, delivery to the system and the badge, one index over all text                                              |
| `computer/`, `egress-proxy/`                                    | The managed browser, control of the desktop, take-over by a person, and the only way of a page or a confined command to the network |
| `remote/`                                                       | The way in for paired phones: listener, encrypted channel, pairing, push, relay                                                     |
| `hosts/`, `link/`, `host-side/`                                 | Computers over SSH: what the desktop knows and does, the protocol between two Cores, and what only the Core of a host has           |
| `host/`                                                         | entries: `electron-entry.ts` (utilityProcess, `parentPort`) and `node-entry.ts` (headless)                                          |

A module exposes its implementation through `index.ts` and its interfaces through `ports.ts`.
`api/compose/` connects modules at startup. The Core owns the writer, vault, provider
connections and all agent processes. A UI reload replaces a port. A Core restart requires
recovery of persisted runs, pending approvals and process state before new work begins.

ESLint enforces the process boundaries. Contract modules depend on one another, Zod and
the oRPC contract library. The Core cannot import Electron or renderer code. The renderer
can import contract types and an explicit list of small runtime modules without Zod
([L30 §5.12](spec/logic/L30-renderer-data-layer.md)). It cannot import the Core.

## From a message to a tool result

1. A command enters the router over a session-bound port. The Core validates the input,
   principal and access policy, writes the message and schedules a run.
2. The native driver assembles context and calls the model through the provider adapter.
   The usage ledger records a row for each call, including interrupted attempts. Unknown
   prices stay unknown. A completed text step and its calls remain paired during replay.
3. The tool pipeline evaluates the validated arguments, pauses for any required decision
   and dispatches only while the run can execute. Local reads verify scope and file identity.
   New instruction files from a confined command remain on disk pending a separate review.
4. Durable session events let a new client resume the transcript. Temporary output frames
   belong to the active stream. Pending user answers have a separate close handshake
   ([ADR 0018](adr/0018-deferred-answer-delivery.md)).

## Context and local data

The Core assembles each turn from the current agent's authorized instructions, memory,
knowledge and visible history. A retained turn keeps a stable prefix. Each new model
request checks the applicable budget, including retries during
[compaction](adr/0038-session-compaction.md). Provider-specific search evidence can
replay only on a matching model. Summaries retain the reply and its provenance
([ADR 0040](adr/0040-provider-search.md)).

The Core publishes a searchable revision only after its data is ready. Text search can
operate without the optional vector extension. The [inference workers](adr/0033-inference-scheduling.md)
coordinate foreground queries, backfill and local OCR. Paid document reading and
embedding have distinct confirmation scopes. An interrupted request that may have
reached a provider requires a new decision before retry
([ADR 0043](adr/0043-interrupted-media.md)). A decision applies to the specific
pause and reader. A settings change retains the outputs of an unchanged reader
when its inputs have not changed. Only the local desktop may request a full
reread ([ADR 0048](adr/0048-knowledge-consent.md)).

Pending uploads belong to the initiating principal. When a message receives a file,
its owner determines who may retrieve the bytes and their derivatives. Artifact versions
retain their own history. Live discovery follows the signed output directory after
provisioning and unlock ([ADR 0046](adr/0046-output-watch-lifetime.md)). HTML previews
use [scoped frame grants](adr/0039-frame-capabilities.md). The desktop protocol handlers
ask the Core to resolve a grant for the requesting client.
The two image workers use the [WebAssembly build of Sharp](adr/0053-linux-image-workers.md)
in Linux Electron to avoid mixing two GLib implementations in the same process.
For Linux desktop SVGs the workers check dimensions and render the original bytes
to a canvas first, preserving labels and embedded illustrations.
They retain native image conversion in standalone Node and on other desktops.

Agent imports use a [private review stage](adr/0045-archive-history-staging.md).
The Core rechecks the reviewed material and binds the new agent, history, access
restrictions, file references and usage in a single transaction. Unaccepted content
cannot start a knowledge job. A restart invalidates outstanding review handles.

## MCP servers and integration accounts

[`buildConnections`](../src/core/api/compose/m5-connections.ts) builds the catalogue
once per Core and shares it with account management, policy and native tools. The
desktop queries these views over RPC. The integrations store retains transient UI
state. Accounts have stable identities independent of their position in the list.
A method index refers to the original catalogue order, including after a release
changes which option the form suggests. The [public probes](adr/0065-public-integration-probes.md)
can verify selected metadata. Effective access requires a separate account grant.

The [launcher](adr/0060-mcp-launch-authority.md) distinguishes permission to launch
a reviewed configuration from approval of its tool definitions. Import reads local
configuration and saves disabled candidates. A preview or draft runs under its own
authorization. [Package locks](adr/0059-mcp-package-locks.md) pin the executable inputs.
The first launch from an installation has its own handshake budget. Discovery
gets a separate deadline. If the peer closes during discovery, the launcher
drains the child before retrying and withholds the start event.
After startup, tools are listed from SQLite. A scoped listing verifies signed rows
inside a [short transaction](adr/0117-signed-inventory.md). Session totals use
[one snapshot](adr/0132-session-tool-totals.md) for the current owner, approved
definitions, permissions, loaded tools and threshold. A new request checks
those inputs again. Execution rechecks access at approval and retry.
Account activity includes acquiring the peer. Only a successful result updates
the last use. Reconnecting starts a fresh count of transport failures.

The [chat picker](../src/renderer/src/features/chat/components/composer/McpDraft.tsx)
adds editable text or a session-bound upload to the active draft. Sending
transfers the upload to the message. An embedded app requests actions through
the [frame boundary](adr/0080-mcp-app-frame-authority.md). While it is visible,
the renderer [checks its binding](adr/0133-mounted-mcp-apps.md) against the
current client. If access ends, the frame closes and its text remains.

The [OAuth service](adr/0103-mcp-authorization-composition.md) resolves approved
endpoints inside the Core. The [project metadata URL](../src/contracts/oauth.ts)
is unset. The [metadata generator](../scripts/oauth-client.ts) reads only the
reviewed constant, checks the resulting document and refuses to replace an
existing one. Registration and sign-in options depend on the selected method and
issuer. Secure Forms hand the Core a one-use submission. Disconnect removes local
access and stops dependent activity. If revocation of an in-flight replacement
cannot be confirmed, the [remaining notice](adr/0131-oauth-retirement.md)
directs the user to the vendor without retaining account details.

## Projects and external runtimes

### From a local folder to a code session

1. A desktop picker returns a short-lived grant. The Core resolves the folder,
   identifies the Git object format and builds a [project review](adr/0140-signed-project-trust.md).
   The review covers the candidate configuration at that location. Setup and
   archive commands each have a separate approval tied to their content.
2. The session selects a worktree. The Core verifies the workspace and derives
   the [repository destinations](adr/0145-code-session-authority.md) from that
   selection. A [checkout reservation](adr/0141-git-run-checkpoints.md) allows
   readers while it serializes writers through the final checkpoint. Private
   checkpoint state keeps the user's staging area intact.
3. The [Code views](adr/0150-code-renderer.md) read the current checkout from
   the shared query cache. A worktree ID distinguishes checkouts with the same
   branch name. The Core reads file changes separately from the summary and
   [parses the patch incrementally](adr/0174-project-diff-parsing.md).
4. [Forge requests](adr/0146-forge-transport.md) resolve a project, a service
   and an account together. A Git profile supplies commit authorship and the
   optional signing method. The selected integration account authorizes service
   operations. A local note uses the pull revision cached for that account.
   When the revision changes during review, Koda stops new writes and keeps
   receipts for confirmed comments. A review or check sent to an agent retains the
   [purpose of the run](adr/0155-code-run-purpose.md).
5. The Core ties a failure explanation to the account, pipeline and attempt.
   It passes the [attempt key](adr/0185-pipeline-explanation-identity.md)
   to the pipeline list and detail views. When the key changes, the detail
   view releases its old stream and ignores late responses.

The Core owns terminal sessions and the PTY host owns the native processes.
The renderer subscribes to output, so reloading a window can attach to a
running session. An interactive terminal runs user commands with local user
permissions. The [agent Git tools](adr/0149-agent-git.md) have their own
review and approval path.

### Selecting a runtime

The [runtime controls](adr/0152-runtime-controls.md) distinguish enabling a
CLI, selecting an executable and signing into an account. Each step can be
unavailable independently. The Core checks the [installation and account](adr/0142-runtime-installation-authority.md)
for the actual machine when it starts a process. The [permission view](adr/0144-runtime-authority.md)
and the execution decision use the same installation and session facts.

The [session scheduler](adr/0168-runtime-session-authority.md) owns the run.
An adapter owns its interaction with a supervised process. A workspace lease
covers the files prepared for that turn. [Local receipts](adr/0160-local-runtime-file-receipts.md)
let recovery distinguish a generated copy from an edited file. When an adapter
reports a quota refusal, [fallback](adr/0170-cli-quota-handoff.md) requires
evidence that starting another turn will not repeat an action. Usage stays
unknown when the runtime supplies no measurement.

The host adapters separate a [remote Core's admission decision](adr/0177-host-runtime-dispatch.md)
from the desktop's choice of login. The receiving Core checks its own
installation and records the effective mode with the admission. An agentless
POSIX host instead [supervises a process group](adr/0178-posix-runtime-pipes.md)
and can stop it when heartbeats cease. Each [forwarded request](adr/0179-agentless-runtime-forward.md)
uses the stream reserved for that process. A [sign-in callback](adr/0180-host-sign-in-callbacks.md)
belongs to the sign-in terminal. The desktop keeps [busy port notices](adr/0183-live-login-port-notices.md)
with the running login. After a missed update it retries notice removal
without restarting the forward.

## Work, events and reports

The areas of `work/` [meet only in the composition](adr/0186-work-module-and-event-consumers.md).
Each one owns its tables and says in its `ports.ts` what it needs from the engine, the integrations
or another area.

### From an occurrence to a run

1. A schedule, a webhook, a poll of a service or an event of Koda itself produces an occurrence. The
   [schedule reader](adr/0188-cron-without-a-library.md) works in the local time of the automation,
   so a change of the clocks neither skips nor repeats one. The listener checks the signature of a
   request over its raw bytes before it reads anything from them.
2. The occurrence gets a row with a key before anything starts. The same delivery, or the same hour
   after a restart, finds that row.
3. Every start goes through [one port](adr/0187-one-port-to-start-work.md). The caller states who the
   run answers for, whether someone watches, and what the text came from. Text of a service or a
   guest makes the run tainted from its first call.
4. The run and the row that asked for it commit together. The scheduler treats the run like any other.

Consumers of stored events, such as the inbox and the search index, keep their position in one table.
An event and the new position commit together, so a crash repeats and loses nothing.

A change in a tracker arrives as a sync job, and a local change leaves through an outbox. The outbox
row is written with the change and names the version that it saw. When both sides changed one field, a
state, a date or a label is settled by a rule. For a title or a description the task shows the
conflict, and the person decides.

### Reports

Every model call and priced tool call has a row in the ledger. Projections by hour serve the reports,
the status bar and the budgets, so the three show the same amounts. A long report runs on a
[reader thread](adr/0190-reader-threads.md) with a read-only connection, and the thread that writes
stays free. Unknown prices and gaps of a runtime are stated as unknown.

## Computer use

An agent gets a browser of its own and, when the person allows it, the screen of the desktop. The two
share the rules for approval and nothing else.

The [browser](adr/0191-browser-behind-its-own-listener.md) is a Chromium with a profile for each agent, or one that several share.
Its only way out is a listener of the Core that asks the network rules for each name. The model reads
the page as text with references, and each action checks that the element is still the one it saw.

The [program that types and clicks](adr/0192-input-driver-in-its-own-process.md) runs in a process of
its own and ends with its pipe. [Main owns the stop](adr/0193-main-owns-the-stop.md): the shortcut
and the button of the indicator end the input even when the Core does not answer.

## Phones

`remote/` opens a second listener, off by default, for devices that the person paired. Whatever way
they come in, each connection starts with [a handshake of our own](adr/0197-an-encrypted-channel-inside-the-connection.md),
and only then does the API see it. A device is a principal with scopes. Every procedure says in its
metadata whether a device may call it, may call it after an approval at the desktop, or never.

The [app of the phone](adr/0196-the-relay-and-the-phone.md) is the same renderer in another build. The
relay is a program of its own that forwards what it cannot read.

## Hosts

A host is a computer that the person reaches over SSH. The connection comes from
[a library or from their own `ssh`](adr/0198-two-ways-over-ssh.md), and everything above it sees the same
`HostLink`. Drivers for POSIX and Windows turn it into the `Workspace` that the tools use, so a tool does
not know where it works.

A host can be used in two modes:

- **Without Koda on it.** The run is on the desktop, and only its commands and files are there. When
  the connection goes, a supervisor ends what would stay behind.
- **With [a Core of its own](adr/0199-the-core-of-a-host.md).** The run goes on there without the desktop.
  The desktop sends it as a bundle, copies its log and stays the one who decides. With "Run on its own"
  the host also starts automations by itself, within an envelope of money and time and with
  [a room for its approvals](adr/0194-a-host-has-a-room-of-its-own.md).

Each side writes down what it owes the other before it says it: an answer, a stop, a deleted
conversation, a key to take back. A new connection first settles those rows, in a fixed order that begins
with the kill switch, and only then starts new work.

## Packages, updates and trouble

[`electron-builder.config.ts`](../electron-builder.config.ts) and `scripts/package/` make one package for each system
and architecture, take out what belongs to another one, and set the fuses. Every program that goes to a
host has its hash in the build manifest, and the packaged app checks itself with `--smoke`.

[Main](../src/main/updates) looks for updates. It verifies the signature of the feed over the bytes it has read,
and gives those bytes to the updater. Before a migration the Core copies the database, so a person can go
back to the version before.

[`diagnostics/`](../src/core/diagnostics) keeps what a process said when it ended badly, and exports it when a
person asks. Reports are sent only after the person turns that on. Such a report is built from a list of
allowed fields, so it holds no message, path or argument.

## Renderer layers

```
app  →  features  →  design-system  →  shared  →  domain
              ↘  services  →  mocks  ↗
```

Arrows mean "may import". The rule is enforced by `eslint-plugin-boundaries` (see `eslint.config.js`).

- **domain** — types only. The vocabulary of the product (`Agent`, `Message`, `Task`…).
- **shared** — framework glue with no product knowledge: i18n, layout/tabs/preferences stores,
  hooks, formatters, `cn`.
- **design-system** — tokens, primitives, mascots, charts, motion presets. Knows domain _types_
  (e.g. `MascotSpec`) but never fetches data.
- **services** owns the renderer data layer. The desktop transport reconnects to a new
  port after a Core restart. A phone has a transport of its own over the encrypted channel. The web
  preview runs a mock Core behind the same contract.
- **features** — one folder per product area. A feature owns its components, translations, routes
  and commands, and publishes them through a `FeatureManifest` in `index.ts`. Features may use each
  other only through that `index.ts`.
- **app** — composes features: registry, router, window shell.

## How a feature plugs in

```ts
// features/tasks/index.ts
export const tasksFeature: FeatureManifest = {
  id: 'tasks', // also the i18n namespace
  routes, // rendered inside the shell
  locales: { en, 'pt-BR': ptBR },
  commands, // shown in quick search
};
```

`app/registry.ts` lists the manifests. The router, i18n and quick search are derived from that list.

## State

- **Core data** uses `useQuery`, `usePagedQuery`, `useCommand` and `useStream`. The data
  layer reconciles cached projections with change events. The inventory is in L30 §5.9.
- **Window chrome**: `useLayout` (sidebar, right panel, search), `useTabs` (title-bar tabs).
- **Preferences**: `usePreferences` (theme, density, locale…), mirrored to `<html data-*>` by
  `PreferencesEffects`.
- **Feature UI state**: local `useState`, or a small Zustand store inside the feature when several
  components share it.

## Shell slots

The shell (`app/shell`) renders the title bar with tabs, the sidebar (`features/sidebar`), the page
`<Outlet>`, the right panel slot and the status bar (`features/statusbar`). Pages contribute to the
shell declaratively:

- `usePageTab({ title, icon, state })` names the current tab.
- `<RightPanelContent>` portals contextual content into the right panel.

## Testing

| Level                   | Tool                                                                | Where                                         |
| ----------------------- | ------------------------------------------------------------------- | --------------------------------------------- |
| Unit / component        | Vitest + Testing Library                                            | `*.test.ts(x)` beside the code                |
| Core and contracts      | Vitest (`node` project)                                             | `src/core/**`, `src/contracts/**` `*.test.ts` |
| End-to-end smoke + a11y | Playwright + axe                                                    | `e2e/*.spec.ts`                               |
| Transport contract      | Vitest with mock and headless Core                                  | `test/contract/*.contract.ts`                 |
| Hosts over SSH          | Vitest with OpenSSH, see [ADR 0200](adr/0200-hosts-in-the-tests.md) | `*.ssh.ts`, `*.ssh-win.ts`                    |
| Native helpers          | Vitest with the built programs                                      | `test/helpers/*.test.ts`                      |
| Phone                   | Playwright with a phone profile                                     | `e2e/pwa/*.spec.ts`                           |
| Electron smoke          | Playwright `_electron`                                              | `e2e/electron/*.electron.ts`                  |
| Visual review           | Playwright screenshots                                              | `pnpm screenshots` → `e2e/__screenshots__/`   |
