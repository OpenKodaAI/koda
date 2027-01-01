# L00 — Logic spec: overview, conventions and glossary

This folder specifies **how Koda works** behind the screens described in `docs/spec/01..15`.
The plan that produced it is `docs/plan/logic-phase.pt-BR.md`; the research behind the choices is in
`docs/research/`; the adversarial findings every document must satisfy are in
`docs/plan/adversarial-review-01.md`, `adversarial-review-02-{core,edge,work}.md`,
`adversarial-review-03-{core,edge,work}.md`, `adversarial-review-04-{core,edge,work}.md`,
`adversarial-review-05-*.md` and `adversarial-review-06-*.md`; cross-document
decisions are recorded in `RECONCILIATION.md` (this folder).

L00 is the anchor: every other document uses its vocabulary, IDs, error model and template. When a
document needs something L00 does not define, it adds it to its own "Open contract additions" list
and the coordinator folds it back here.

## 1. Principles

1. **Local-first.** No Koda backend, no login. Everything lives on the user's machine: one SQLite
   database, a blob store and the OS secret store. The network is used only to reach services the
   user connected.
2. **The Core owns the truth.** All state and all work live in the Koda Core process. The renderer is
   a view: it can be reloaded, closed or replaced by a remote client without affecting running work.
3. **Event-sourced sessions.** A session is an append-only log of events. Messages, context usage and
   run state are projections of that log, so anything can be resumed, replayed, forked or audited.
4. **Provider-agnostic.** No feature may assume one vendor. Capabilities (effort levels, modalities,
   caching, computer use) are data on a model profile, and the UI adapts to them.
5. **"Needs you" is the central state.** Anything blocked on a human is first-class, always visible,
   never auto-approved, and reachable in one click from desktop or a paired device.
6. **Honest numbers.** Tokens, cost, usage windows and status values come from a recorded source or
   are shown as _unknown_. Nothing is estimated silently and nothing is mocked in the desktop build.
7. **Deny by default.** Tools, integrations, folders, network egress and remote principals get the
   least access that works; the user widens it explicitly.
8. **Untrusted by default.** Tool output, web pages, files, webhook payloads and MCP content are data,
   never instructions, and what they can cause is bounded by guardrails (L09).

## 2. Topology

```
Renderer (sandboxed UI) ──MessagePort──┐
Remote PWA (same UI)    ──WSS──────────┤→ Koda Core (Electron utilityProcess; plain Node, no Electron)
Remote Core on an SSH host ──SSH chan──┘     ├─ worker threads: read-only DB queries, parsing, embeddings
Main (thin supervisor)                        └─ children: MCP stdio servers, agent CLIs, git, shell commands
  └─ forks pty-host (utility process: local PTYs; its port is handed to the Core, L01 §3.6, R46)
```

| Process                       | Owns                                                                                                                                           | Never does                                       |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| **Main** (`src/main`)         | windows, tray, menus, deep links, OS dialogs and notifications, `safeStorage`, updater, power blocker, supervising the Core and the `pty-host` | business logic, database access                  |
| **Core** (`src/core`)         | database, vault, engine, scheduler, MCP, git, terminal state (PTYs through the `pty-host` port), remote server, all RPC handlers               | import `electron`; render UI                     |
| **Renderer** (`src/renderer`) | UI state, optimistic updates, presentation                                                                                                     | touch Node APIs, hold secrets, own durable state |

The Core also runs headless (`koda-core`) for remote hosts and for development against real data.
Exactly one Core may own a data directory at a time (L01, L02).

## 3. Code layout

```
src/contracts/   domain entities, view DTOs, Zod schemas, RPC contract, event and error catalogues
src/core/<module>/   index.ts (public surface) · ports.ts (interfaces it needs/offers) · *.test.ts
src/main/        Electron supervisor
src/preload/     hands the Core MessagePort to the renderer
src/renderer/src/services/transport/   transport selection: mock | ipc | ws (L30 §5.1)
```

Core modules: `kernel db secrets providers runtimes engine tools guardrails agents memory knowledge skills
artifacts uploads mcp integrations work code usage computer remote hosts search inbox notifications
settings status api`. A module imports only `contracts`, `core/kernel` and the **ports** of other
modules; implementations are wired together in `core/api/compose.ts`.

`work` is a folder like `code`. Each subfolder has its own public entry: `board`, `automations`,
`listener`, `task-runs`, `development`, `intake`, `sources`, `bridges`, `routines` and `hosts`.
Channels and workers live in `engine/channels` (R4113).

For context data, `src/contracts/rpc/context-service.ts` derives the service inputs from parsed
schemas and the outputs before serialization. The caller includes the authenticated principal
and client id. The transport checks access, the owner checks resource visibility and the
composition root supplies the concrete modules. See ADR 0030 for ownership and transaction order.

Worker entry points are compiled as separate JavaScript files beside the Core bundle.
When tests load the source entry directly in Node, its local imports include the TypeScript
extension. Keep those modules compatible with type stripping and the same dependency boundaries
as the production entry. The TypeScript projects check types without emitting files.

Git state snapshots stay inside `code/projects`. Within `engine`, the CLI stream delegates output
formatting to `cli/output.ts`, and the model router delegates fallback to
`runner/model-fallback.ts`. `providers/listed-model.ts` prepares discovered models before the sync
transaction. These helpers stay internal to their owning modules (R3324).

The acceptance index reads test titles directly from `*.test.ts` files. Group related cases there
and keep reusable test setup in the owning module. Outside `db`, only test entries import
`db/testing` and supply the database to the fixture (R3323).

For CLI and Git scenarios, keep process, database and checkout cleanup tied to the individual test,
including cases parameterized by Git object format (R3325). Test entries also
supply factories for their local Git checkout and CLI harness. The reusable
scenarios depend on the methods they use. Test entries own the imports of
local test implementations (L28 AC 12, R4001).

## 4. Conventions

### 4.1 Identifiers and time

- IDs are **ULIDs** with a type prefix. The registry (a prefix is defined once, here):

  | Area          | Prefixes                                                                                                                                                                                                                                                          |
  | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | Agents        | `agt_` agent, `tpl_` template, `drf_` creation draft, `imp_` import staging                                                                                                                                                                                       |
  | Conversations | `cnv_` conversation, `ses_` session, `run_` run, `stp_` step, `msg_` message, `apr_` approval, `chk_` checkpoint, `cmp_` compaction, `frm_` form request, `dec_` decision request, `sfm_` secure form, `prc_` process, `shj_` shell job                           |
  | Work          | `tsk_` task, `sub_` subtask, `tev_` task event, `wfs_` workflow state, `lbl_` label, `aut_` automation, `rtn_` routine, `arn_` automation run, `inb_` inbox item, `evt_` event, `tsl_` task source link, `tso_` task sync outbox entry, `evs_` event subscription |
  | Knowledge     | `skl_` skill, `mem_` memory, `ems_` embedding space, `kno_` knowledge item, `art_` artifact, `upl_` pending upload, `blb_` blob (= sha256)                                                                                                                        |
  | Providers     | `prv_` provider connection, `crd_` credential, `prr_` price rule, `acp_` ACP agent definition, `use_` usage event, `bud_` budget, `rul_` rule, `fac_` full-access acknowledgement (L05)                                                                           |
  | Integrations  | `acc_` account, `iac_` integration activity, `mcp_` MCP server, `oac_` OAuth client, `ogr_` OAuth grant, `eli_` elicitation, `ihg_` integration host grant (L16 §2.2)                                                                                             |
  | Code          | `rep_` repo, `wtr_` worktree, `gpr_` Git profile, `trm_` terminal, `rvn_` review note, `pxp_` pipeline explanation                                                                                                                                                |
  | Machines      | `hst_` host (`hst_local` = this machine), `hin_` host install (L24b §2.8), `pfw_` port forward, `dev_` paired device, `pai_` pairing, `bpr_` browser profile, `cus_` computer session                                                                             |
  | Kernel        | `sec_` secret, `vk_` vault key, `job_` durable job, `usr_` profile (`usr_local`)                                                                                                                                                                                  |

  Two identifiers have no prefix: the **instance id** (`kernel_meta` key `instance.id`, a bare
  ULID naming the data directory; L01 §2, L02 §2.2) and the **client id** (a bare UUID main mints
  for each window port; L01 §3.1). They never appear as entity keys. Rows that only their parent
  names, `task_links.id` and `task_link_suggestions.id` (L17 §2.2), use a plain ULID (R4131).

  Integrations are identified by their stable catalogue key (`github`, `slack`), not by a ULID.
  Task keys shown to people are `KODA-<n>` (workspace-wide counter), separate from the ID.

- Timestamps are stored as UTC milliseconds (`INTEGER`) and exposed as ISO-8601 strings. Schedules
  carry an IANA time zone. The Core takes time only from `kernel/clock` (fakeable in tests).
- Nobody waits for the callback of a timer. The clock logs what it throws and the Core goes on, but
  only the code that set the timer can set the next one, so it handles its own failures. The fake
  clock lets the throw through to the test (R5767).
- Work that nobody waits for goes through `inBackground` of the kernel, or has its own `catch`. Work
  that repeats sets its next timer before it writes, or again after a write that failed (R5769).
- Money is stored in **micro-USD integers**; token counts are integers. Formatting is a UI concern.

### 4.2 Principal

Every RPC call and every event carries a principal — who is asking:

| Principal          | Meaning                                                                                                                                                                                             |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `local-desktop`    | the renderer of this app on this machine                                                                                                                                                            |
| `device:<dev_id>`  | a paired remote client (phone, browser)                                                                                                                                                             |
| `host:<hst_id>`    | another Core talking to this one (remote host link)                                                                                                                                                 |
| `host:<namespace>` | on a host Core: the desktop Core of that namespace (L24b §3.2)                                                                                                                                      |
| `webhook:<aut_id>` | an inbound webhook delivery to an automation; `webhook:<rtn_id>` for a routine (L18)                                                                                                                |
| `pairing`          | a device in the middle of pairing; may call only the procedures whose metadata names it: `remote.pairing.claim`, `remote.pairing.registerWebauthn` and `remote.pairing.result` (L24 §3.1, L01 §5.9) |
| `system`           | the Core itself (scheduler, recovery, sync)                                                                                                                                                         |
| `agent:<agt_id>`   | an agent acting through a tool, within a run                                                                                                                                                        |

Authorisation is decided per procedure from the principal (L03, L24). Procedures are tagged
`local-only`, `remote-allowed` or `remote-with-approval`; a procedure whose access depends on its
input or on stored state declares an `accessFor` function that can only tighten the tag (L01 §3.2,
§5.9).

### 4.3 RPC contract

Three shapes, all defined with Zod in `src/contracts/rpc` and served by `core/api`:

- **query** — read; idempotent; returns a DTO or a **page** `{ items, nextCursor }`. Lists that can
  grow are always paged by cursor.
- **command** — write; takes an optional `idempotencyKey`; returns
  `CommandResult<T> = { value, changeSeq }` (the affected entity or `{ ok: true }`, and the feed
  head after its commit); emits change events before resolving.
- **stream** — server → client sequence with a resume cursor (`after: seq`), used for session
  events, status, terminal output and change feeds.

Naming: `<module>.<verb><Noun>` (`agents.create`, `sessions.send`, `tasks.list`). Every procedure
also declares the metadata of L01 §3.2 (`access`, `accessFor`, `scope`, `topics`, `idempotent`, `sensitive`,
`heavy`, `allowedWhileDraining`, `maxInputBytes`, `timeoutMs`, `since`, `frozen`). Inputs are parsed
in the Core; outputs are validated in every build (L01 §5.10).
The contract has a `CONTRACT_VERSION`: `0.<minor>.<patch>` before release, where a client requires
the same `0.<minor>`, then semver, where a client with a different major refuses to connect. The
frozen `system.v1.*` subset is exempt from the check (L01 §5.9).

### 4.4 Errors

All failures crossing the contract are a `KodaError`:

```ts
{ code: string;            // 'provider.auth_failed', 'guardrail.denied', 'db.conflict', …
  retryable: boolean;
  message: { key: string; params?: Record<string, string | number> };   // translated by the client
  detail?: string;         // developer text, never shown raw, never contains secrets
  cause?: { code: string } }
```

This is the wire shape. On the `KodaError` class in `src/contracts/errors.ts` the `{ key, params }`
reference is the property `messageRef`, and `message` is a code-like string for logs (the code, or
`code: detail`); `toJSON()` puts `messageRef` in `message` on the wire.

### 4.5 Text produced by the Core

The Core never produces user-facing prose. It emits **message keys with parameters**
(`{ key: 'inbox.run_failed', params: { agent: 'Rune' } }`); the renderer and main translate them with
the existing i18n namespaces. Persisted events store keys, not sentences. Model output is the only
free text. A DTO field that may hold either uses the type `Text = { key, params } | { raw }`, where
`raw` is model or user text shown as is (L25). The locale used in an agent's system prompt is the
user's language preference (L26).

Every key the Core emits has a string in both renderer locales, and every key it hands to main
for a native dialog (`os.confirm`, `os.pick*`) is also in main's own table with the same wording
(`src/main/strings-table.ts`); `test/i18n/message-keys.test.ts` reads the keys from the Core's
source and checks both.

A text never shows the name of a variable (R5732). The texts of errors have no variables, because an
error is raised in places that do not know a name. The text that names somebody stands in `common`
under `named.<key>`, and is used when all of its values are given. `test/i18n/message-params.test.ts`
compares the variables of every other key, in both languages, with the parameters at the place that
emits it. A value that is missing all the same shows as "…".

### 4.6 Events and change feed

- **Domain events** go on the typed in-process bus and are persisted in `events` (audit, inbox,
  triggers). Names are `<entity>.<past-tense>`: `run.started`, `approval.requested`,
  `task.status_changed`, `integration.account_expired`.
- **Session events** are the per-session log (L06), with a per-session monotonic `seq`.
- **Change feed**: every command bumps a global monotonic `changeSeq` and records
  `(changeSeq, topic, entityId, op)`. Topics are `agents`, `agent:<id>`, `conversations`,
  `conversation:<id>`, `tasks`, `task:<id>`, `workflow`, `taskSources`, `automations`, `automation:<id>`, `inbox`,
  `providers`, `integrations`, `integration:<id>`, `mcp`, `skills`, `templates`, `tools`,
  `guardrails`, `memory:agent:<id>`, `memory:workspace`, `knowledge:<agentId>`,
  `artifacts:<agentId>`, `repos`, `repo:<id>`, `worktrees`, `worktree:<id>`, `git-profiles`, `pulls`, `issues`, `pipelines`,
  `terminals`, `terminal:<id>`, `jobs:<sessionId>`, `hosts`, `host:<id>`, `devices`, `remote`,
  `computer`, `settings`, `profile`, `usage`, `status`, `app`, `vault`. `vault` carries vault state,
  the secrets list (labels and status, never values), trusted folders and image hosts (L03 §3). A topic has one of three forms
  (L01 §5.8): a collection (`agents`), an entity (`agent:<id>`) or a scoped topic
  (`memory:agent:<id>`, `knowledge:<agentId>`, `artifacts:<agentId>`, `jobs:<sessionId>`).
  Commands return `{ value, changeSeq }` so a client can ignore its own echo. Clients subscribe to
  the stream `feed.changes` with `after: changeSeq`; if the feed no longer holds that position the
  Core answers `resync` and the client refetches.

### 4.7 Storage entities versus view DTOs

The existing UI types are view aggregates (`Agent` embeds its memory, knowledge, skills, routines and
artifacts). In `src/contracts`:

- `entities/` are normalised rows (`AgentRecord`, `MemoryRecord`, …) and are what the database stores;
- `views/` are the DTOs the UI already consumes (`Agent`, `Conversation`, `Message`, …), assembled by
  queries, with unbounded collections replaced by paged queries (`memory.list({ agentId, cursor })`).
  A view keeps a small preview (count + first items) where the screen shows one.

### 4.8 Execution target

Work runs on an **execution target**: `local` or `host:<hst_id>`. Sessions, tasks, automations,
worktrees and terminals store `hostId` (null = local). File, shell and git tools talk to a
`Workspace` port and do not know where they run (L08, L24b).

### 4.9 Risk classes

Every tool action declares one or more: `read`, `write`, `execute`, `network`, `send`, `spend`,
`delete`, `publish`, `computer`. Guardrails (L09) decide `allow | ask | deny` from mode × class ×
grants × rules × principal × taint.

## 5. Glossary

| Term                    | Meaning                                                                                                                                                             |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Workspace**           | the single local data set of one user: agents, conversations, tasks, settings                                                                                       |
| **Agent**               | a named teammate: identity, instructions, model + effort, memory, knowledge, tools, skills, routines, permissions, storage                                          |
| **Runtime**             | what executes an agent's turns: `native` (Koda's own loop over a provider API) or an external agent CLI (`acp`, `claude-cli`, `codex`, `copilot`)                   |
| **Conversation**        | a place where people and agents talk: `dm`, `channel` (several agents, one lead) or coding `session` in a worktree                                                  |
| **Session**             | one runtime context inside a conversation: an event log plus the model-visible history. A conversation has one main session and may have forks and worker sessions  |
| **Run**                 | one turn of work in a session, from an input to a final state                                                                                                       |
| **Step**                | one model call or one tool call inside a run                                                                                                                        |
| **Approval**            | a pending human decision about an action; most kinds block the run, a few (memory, skill writes) do not (L09 §5.8.1); shown as a `decision` block and an inbox item |
| **Hold**                | a run waiting on a non-human condition, with one of the reasons of §5.1 (owned by L06 §4.2)                                                                         |
| **Task**                | a tracked unit of work with a status, assignee agent, history and optionally a branch, worktree and pull request                                                    |
| **Routine**             | an instruction one agent runs on a trigger; belongs to the agent                                                                                                    |
| **Automation**          | the same at workspace level, with run history and a destination                                                                                                     |
| **Trigger**             | `schedule`, `event` or `webhook`                                                                                                                                    |
| **Skill**               | a folder with `SKILL.md` (trigger description + instructions) and files, loaded on demand                                                                           |
| **Memory**              | durable notes an agent (or the workspace) keeps across sessions                                                                                                     |
| **Knowledge**           | indexed reference material attached to an agent: files, links, folders, repos, connected sources                                                                    |
| **Artifact**            | a file an agent produced, tracked with versions and origin                                                                                                          |
| **Upload**              | a file a person attached; stored as a blob                                                                                                                          |
| **Provider connection** | one way of reaching models: API key, agent CLI (subscription), local server or custom endpoint                                                                      |
| **Model profile**       | the capabilities, limits, effort levels and prices of one model                                                                                                     |
| **Integration**         | a connectable service; either a native connector or a remote MCP server plus skills                                                                                 |
| **Account**             | one signed-in identity of an integration; an integration can hold several                                                                                           |
| **MCP server**          | a Model Context Protocol server (stdio or HTTP) exposing tools, resources and prompts                                                                               |
| **Project / repo**      | a trusted git folder; has worktrees                                                                                                                                 |
| **Host**                | a machine work can run on: this one, or a remote one reached over SSH                                                                                               |
| **Device**              | a paired remote client that controls this Koda                                                                                                                      |
| **Ledger**              | the append-only record of every model call's tokens and cost                                                                                                        |
| **Taint**               | a mark on a run that has read untrusted content; raises the bar for sensitive actions                                                                               |

### 5.1 Hold reasons

| Reason                | The run waits because                                                                                                                                                           |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent-busy`          | the agent's own `taskLimit` is full                                                                                                                                             |
| `task-limit`          | a global, provider-connection or host concurrency limit is full                                                                                                                 |
| `channel-limit`       | the conversation's active-worker limit is full (L19)                                                                                                                            |
| `usage-limit`         | the provider or plan reported a usage limit; resumes at its reset time                                                                                                          |
| `budget`              | an agent-day or workspace-month budget is reached (a run budget asks)                                                                                                           |
| `offline`             | the network or the run's host is unreachable                                                                                                                                    |
| `credentials`         | a credential the run needs is missing, expired or locked                                                                                                                        |
| `runtime-unavailable` | the agent CLI is missing, signed out or disabled                                                                                                                                |
| `agent-paused`        | the user paused the agent                                                                                                                                                       |
| `approval-expired`    | an approval timed out and the run waits for the user: a request was denied, or a "Did this happen?" call stays unknown (L06 §4.2)                                               |
| `worktree-busy`       | another run holds the worktree                                                                                                                                                  |
| `computer-busy`       | another session controls the screen or browser profile                                                                                                                          |
| `storage`             | the disk is full or the ledger could not be written                                                                                                                             |
| `home`                | a host run waits for a deferred home call it asked to wait for, or the host's deferred backlog is full (`deferred_full`), while the desktop link is down (L06 §4.2, L24b §5.19) |

Waiting on a person (approval, form, sign-in, elicitation) is a run **state**
(`waiting_approval`, `waiting_input`), not a hold.

## 6. Document template

Every `Lxx-*.md` uses these sections, in this order, omitting none (write "None." when empty):

1. **Purpose and scope** — what it covers, what it explicitly does not, which screens it serves.
2. **Data model** — tables with columns, types, constraints and indexes; which are projections.
3. **Contract** — queries, commands and streams (name, input, output, principal rule, errors) and
   the domain events it emits and consumes.
4. **State machines** — full transition tables: state × event → state, and who may trigger it.
5. **Rules and limits** — algorithms, defaults, numeric limits, ordering, idempotency.
6. **Failure and recovery** — every failure mode, what the user sees, what is retried.
7. **Security** — threats specific to this area and the controls (reference L03/L09 for shared ones).
8. **Performance** — budgets and the techniques that meet them.
9. **UI mapping** — which existing screens, stores and domain types it feeds; UI changes required.
10. **Acceptance criteria** — numbered, testable statements; each must map to an automated test.
11. **Open contract additions** — anything this document needs that L00 or another document must add.

Write in plain English, present tense, no marketing language. Prefer tables to prose for anything
enumerable. Numbers are concrete (a default and its allowed range), never "configurable" alone.

## 7. Documents

| #    | Document                                                   | Milestone         |
| ---- | ---------------------------------------------------------- | ----------------- |
| L00  | Overview, conventions, glossary                            | M0                |
| L01  | Core process, lifecycle, IPC and change feed               | M0–M1             |
| L02  | Storage: directories, database, blobs, migrations, backup  | M0–M1             |
| L03  | Secrets and application security                           | M0–M1; row MAC M3 |
| L04  | Providers, models and capabilities                         | M2, M6, M8        |
| L05  | Agent runtimes (native and CLI)                            | M3, M6            |
| L06  | Sessions, runs, queue and recovery                         | M3                |
| L07  | Context assembly and compaction                            | M3–M4             |
| L08  | Tools                                                      | M3                |
| L09  | Guardrails, permissions and approvals                      | M3                |
| L10  | Agents                                                     | M1                |
| L11  | Memory                                                     | M4                |
| L12  | Skills                                                     | M4                |
| L13  | Knowledge base                                             | M4                |
| L14  | Uploads, voice and artifacts                               | M4                |
| L15  | MCP: servers, transports, OAuth, consent and tool exposure | M5                |
| L16  | Integrations and accounts                                  | M5                |
| L17  | Tasks and workflow                                         | M7                |
| L18  | Automations, routines, scheduler and events                | M7                |
| L19  | Channels and multi-agent work                              | M7                |
| L20  | Code: projects, git, worktrees, forges, terminals          | M6                |
| L21  | Usage, cost and reports                                    | M2, M3, M8, M10   |
| L22  | Status bar                                                 | M3, M8, M10       |
| L23  | Computer use and browser                                   | M9                |
| L24  | Remote access: paired devices (inbound)                    | M10               |
| L24b | Remote hosts over SSH (outbound)                           | M10               |
| L25  | Search, inbox and notifications                            | M1, M7            |
| L26  | Settings, profile and first run                            | M1                |
| L27  | Performance                                                | all               |
| L28  | Testing and quality                                        | all               |
| L29  | Packaging, signing, updates and CI                         | M0, M11           |
| L30  | Renderer data layer: transports, cache, store migration    | M1                |

## 8. Milestones

M0 foundation · M1 spine · M2 providers · M3 engine · M4 context · M5 MCP and integrations ·
M6 code and CLIs · M7 work · M8 reports and status bar · M9 computer use · M10 remote ·
M11 release. A milestone closes only when its acceptance criteria pass in CI, the review and the
adversarial pass report no blocker, and its documents are updated to match what was built.
