# L19 — Channels and multi-agent work

Milestone M7. Module `core/engine/channels` (channel router, worker supervisor, R4113) with tools
registered in `core/tools`. Depends on L06 (conversations, sessions, runs, queue, holds, handoff),
L07 (context of other members' messages), L08 (tool registry and schemas), L09 (guardrails,
audience, budgets), L10 (agents), L21 (ledger).

## 1. Purpose and scope

Covers conversations with more than one agent: channels whose members all read a message and where
the ones it concerns answer (§5.1.1), with a **lead** agent that routes user requests, `@mention`
bypass, the channel tools (`channel_assign`, `channel_transfer`,
`channel_reply`, `channel_result`, `channel_cancel`), **workers** (sub-runs that a lead or a
`delegate` call starts, shown as `worker` blocks), who may be assigned or delegated to and with
which permissions, the limits on fan-out, the worker controls Stop / Continue / Reassign / Cancel,
`agent-joined` notices, the channel context given to members, and how cost of sub-runs is
attributed.

Not covered: the single-agent run lifecycle and the session queue (L06), tool risk, approvals and
the audience table (L09), how other members' messages are rendered into a member's context (L07
§5.11), task assignment (L17), automation runs (L18; they may delegate under the same rules).

Screens: chat page for `channel` conversations and multi-agent `dm`s (header members, members
panel, composer `@` menu with `@everyone` and "Bring into this chat"), coordinator `session`
conversations with `worker` blocks (04), status bar running agents (03), reports per agent (12).

## 2. Data model

Channels are rows of `conversations` (L06) with `kind = 'channel'`. Workers started by
`channel_assign` or `delegate` run in child conversations (L06 `origin = 'worker'`,
`parent_conversation_id`, `hidden = 1`), each with its own session (L06 §5.3). This document adds:

### 2.1 `conversation_members`

L19 owns this table in the L02 catalogue. L06 §2.1 refers to it. M6 installs the
table for per-agent runtime checks (L05 AC 23, R3231, ADR 0159). The upgrade imports
known leads of existing channels under the system principal. M7 owns the membership
commands and channel routing. Only the channel module writes member rows, in the transaction that
creates the conversation, and the M7 migration repeats the import for leads added since (R4108).

| Column            | Type    | Null | Default    | Notes                                                                                           |
| ----------------- | ------- | ---- | ---------- | ----------------------------------------------------------------------------------------------- |
| `conversation_id` | TEXT    | no   |            | FK `conversations.id` CASCADE                                                                   |
| `agent_id`        | TEXT    | no   |            | FK `agents.id` CASCADE                                                                          |
| `role`            | TEXT    | no   | `'member'` | `lead·member`                                                                                   |
| `joined_at`       | INTEGER | no   |            |                                                                                                 |
| `joined_via`      | TEXT    | no   |            | `created·added·mention·destination` (§5.5)                                                      |
| `joined_by`       | TEXT    | no   |            | principal that added it (a user, or `system` for an automation destination the user configured) |
| `position`        | INTEGER | no   |            | order in the header and `@` menu                                                                |

PK `(conversation_id, agent_id)`; partial UNIQUE `(conversation_id)` where `role = 'lead'`; index
`(agent_id)`. `Conversation.agentIds` and `leadAgentId` are read from this table. Max 12 members.
Removing a member deletes its row (history is in `channel.member_removed`).

### 2.2 `channel_requests`

One row per user message that starts work in a multi-agent conversation.

| Column                     | Type    | Null | Notes                                                                                                   |
| -------------------------- | ------- | ---- | ------------------------------------------------------------------------------------------------------- |
| `id`                       | TEXT    | no   | PK; equals the user message id `msg_`                                                                   |
| `conversation_id`          | TEXT    | no   | FK CASCADE                                                                                              |
| `mode`                     | TEXT    | no   | `routed·mentioned·everyone`                                                                             |
| `root_run_id`              | TEXT    | yes  | the lead's run, or null for `mentioned`/`everyone`, and for `routed` when other members answer (§5.1.1) |
| `auto_assignments`         | INTEGER | no   | count of `channel_assign` calls (§5.3)                                                                  |
| `transferred`              | INTEGER | no   | 1 after a `channel_transfer` (one per request)                                                          |
| `state`                    | TEXT    | no   | `open·settled·cancelled`                                                                                |
| `followup_run_id`          | TEXT    | yes  | the lead follow-up run of the current round (§5.2)                                                      |
| `followup_round`           | INTEGER | no   | follow-up rounds queued so far; default 0 (§5.2)                                                        |
| `created_at`, `settled_at` | INTEGER |      |                                                                                                         |

### 2.3 `workers`

A worker is a run that this document supervises; this table holds what the `worker` block and the
controls need.

| Column                    | Type    | Null | Notes                                                                                                                   |
| ------------------------- | ------- | ---- | ----------------------------------------------------------------------------------------------------------------------- |
| `run_id`                  | TEXT    | no   | PK, FK `runs.id`; the worker's current run                                                                              |
| `worker_id`               | TEXT    | no   | stable id across Continue (`run_` of the first run)                                                                     |
| `conversation_id`         | TEXT    | no   | the conversation the request or call came from                                                                          |
| `worker_conversation_id`  | TEXT    | yes  | child conversation (`assign`/`delegate`); null for `mention` (runs in `conversation_id`)                                |
| `session_id`              | TEXT    | no   | session the run is in                                                                                                   |
| `request_id`              | TEXT    | yes  | FK `channel_requests.id`                                                                                                |
| `parent_run_id`           | TEXT    | yes  | the run that started it; null for `mention`                                                                             |
| `root_run_id`             | TEXT    | no   | top of the tree (its own run for `mention`)                                                                             |
| `depth`                   | INTEGER | no   | 1 for a direct worker; 0 for `mention`                                                                                  |
| `origin`                  | TEXT    | no   | `channel_assign·delegate·mention` (a transfer target is `mention`)                                                      |
| `agent_id`                | TEXT    | yes  | target agent; null for an anonymous `delegate` worker                                                                   |
| `name`                    | TEXT    | no   | agent name, or the `delegate` label (≤ 60 chars)                                                                        |
| `provider_id`, `model_id` | TEXT    | no   | what it runs on                                                                                                         |
| `instruction`             | TEXT    | no   | ≤ 8,000 chars                                                                                                           |
| `state`                   | TEXT    | no   | §4.1                                                                                                                    |
| `summary`                 | TEXT    | yes  | ≤ 600 chars, model text                                                                                                 |
| `block_message_id`        | TEXT    | yes  | message holding its `worker` block; null for `mention`                                                                  |
| `block_index`             | INTEGER | yes  | null for `mention`                                                                                                      |
| `synthesize`              | INTEGER | no   | 1 when the lead wants the result back                                                                                   |
| `detached`                | INTEGER | no   | 1 for a replayed deferred `delegate` whose caller had ended, or whose caller continued without `wait` (§5.4); default 0 |
| `deferred_call_id`        | TEXT    | yes  | the host's `callId` when the worker came from a deferred `delegate` (§5.4)                                              |
| `started_at`, `ended_at`  | INTEGER |      |                                                                                                                         |

Indexes: `(conversation_id, state)`, `(root_run_id)`, `(worker_id)`, UNIQUE `(deferred_call_id)`
where not null. The slot lender of §5.3 is `runs.lender_run_id` (L06 §2.3), because the scheduler
needs it for every worker run (R4136).

## 3. Contract

Principal rule: R = `remote-allowed` (all of them; worker controls act only on the caller's own
workspace and are reversible or bounded). Every command needs device scope `chat` (R4119).

### 3.1 Queries

| Name               | Input                                 | Output                                                                                    | Rule |
| ------------------ | ------------------------------------- | ----------------------------------------------------------------------------------------- | ---- |
| `channels.members` | `{ conversationId }`                  | `{ agentId, role, busy: boolean }[]`                                                      | R    |
| `workers.list`     | `{ conversationId, state?, cursor? }` | page of `{ workerId, runId, workerConversationId?, name, agentId?, state, summary?, at }` | R    |

### 3.2 Commands

| Name                    | Input                                                  | Output                                                   | Rule | Errors                                                 |
| ----------------------- | ------------------------------------------------------ | -------------------------------------------------------- | ---- | ------------------------------------------------------ |
| `channels.create`       | `{ title (1–80), tag?, agentIds (1–12), leadAgentId }` | `Conversation` (the only way to create a channel, R4108) | R    | `channel.lead_not_member`, `channel.too_many_members`  |
| `channels.addMember`    | `{ conversationId, agentId }`                          | `Conversation`                                           | R    | `channel.too_many_members`, `agent.archived`           |
| `channels.removeMember` | `{ conversationId, agentId }`                          | `Conversation`                                           | R    | `channel.cannot_remove_lead`                           |
| `channels.setLead`      | `{ conversationId, agentId }`                          | `Conversation`                                           | R    | `channel.not_member`, `agent.archived`                 |
| `workers.stop`          | `{ workerId }`                                         | `{ ok }`                                                 | R    | `worker.not_active`                                    |
| `workers.continue`      | `{ workerId, text? (≤ 4,000) }`                        | `{ runId }`                                              | R    | `worker.not_stopped`, limits of §5.3                   |
| `workers.reassign`      | `{ workerId, agentId }`                                | `{ workerId }` (new)                                     | R    | `channel.not_member`, `worker.final`, `agent.archived` |
| `workers.cancel`        | `{ workerId }`                                         | `{ ok }`                                                 | R    | `worker.final`                                         |

`sessions.send` (L06) is the entry point for user messages; routing (§5.1) happens inside it.
These user commands (a `local-desktop` or `device:*` principal) add members. An agent adds one only
with the tools of §3.5, and each time a person says yes to the card that names who joins.

### 3.3 Tools

Schemas are registered in L08 §5.10; this document owns their effect. Available to the lead's run
in a channel, except where noted. Risk class: none of their own; the work a worker does is classed
by its own tools.

| Tool               | Caller                         | Input                                                                                                                                                                                          | Effect                                                                                                             |
| ------------------ | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `channel_assign`   | lead                           | `{ agentId, instruction, synthesize?: boolean }`                                                                                                                                               | starts a worker for a member (§5.2) and appends a `worker` block to the lead's message                             |
| `channel_transfer` | lead                           | `{ agentId, note }`                                                                                                                                                                            | ends the lead's run; the member answers the request directly in the channel with `note` as handoff                 |
| `channel_reply`    | lead, worker                   | `{ markdown }` (≤ 8,000 chars)                                                                                                                                                                 | posts a message in the channel as the caller without ending its run; for a worker, also sets the block to `update` |
| `channel_result`   | worker                         | `{ markdown, blocks? }`                                                                                                                                                                        | posts the worker's result in the channel, sets the block to `finished` with `summary`, ends the worker run         |
| `channel_cancel`   | lead                           | `{ workerId, reason }`                                                                                                                                                                         | cancels a worker of the same request                                                                               |
| `delegate`         | any run, any conversation kind | `{ agent_id?, instruction, label?, model?, on?: 'host' \| 'desktop', wait?: boolean }` (`on`, `wait`: effective for host callers, §5.4; accepted and ignored on the desktop, L08 §5.10, R4117) | starts an anonymous or agent worker (§5.4); waits and returns its result as the tool result                        |

`delegate` always waits for the worker: there is no fire-and-forget mode (reason: a background
result has no defined way back into the caller's context). The one exception is a host caller whose
call is deferred while the link is down (§5.4): the result is `{ status: 'deferred', callId }`
unless `wait: true` holds the run until the replay. `label` names an anonymous worker on its
block (default: the first 60 characters of `instruction`).

### 3.4 Events

Emits (L18 §2.6) `worker.started` and `worker.finished` (both with `detached` for a detached worker,
§5.4), `worker.failed`, `worker.cancelled`, `worker.deferred_waiting` (§5.4),
`channel.member_added`, `channel.member_removed`, `channel.lead_changed`. Consumes `run.*` for
worker runs (L06), `agent.deleted` (L10) and `conversation.deleted` (L06). Change-feed topics:
`conversation:<id>` (members, blocks), `conversations`.

### 3.5 Agents and channels that an agent makes

When the person asks for it, an agent can add to the team (ADR 0202). Schemas are in L08 §5.10, the
group is `delegation`, and the limits are `WORK_TOOL_LIMITS`.

| Tool             | Input                                                                                           | Effect                                                                                                                                                   |
| ---------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `team_list`      | `{}`                                                                                            | every agent that is not archived (id, name, role, description, paused), and the channels the caller is a member of with their members. Class `read`      |
| `agent_create`   | `{ agents: [1–5] { name (1–32), role (1–40), description? (≤ 280), instructions (20–4,000) } }` | creates all of them or none; a name that is taken is `agent.name_taken`. Class `write`. Appends an `agents` block to the reply                           |
| `channel_create` | `{ title (1–80), agent_ids (1–12), lead_agent_id? }`                                            | creates a channel with the caller in it. The lead is the caller unless the call names another member. Class `write`. Appends a `channel` block           |
| `channel_invite` | `{ conversation_id, agent_ids (1–12) }`                                                         | adds all of them or none to a channel the caller is a member of; any other → `guardrail.denied` (`not_member`). Class `write`. Appends a `channel` block |

- **A person says yes each time.** The three writes persist `instructions`: they ask in every mode,
  there is no "Always allow", and a phone can answer (L09 §5.5 step 17, §5.8). The card shows
  everything the call writes instead of the name of the tool: for each agent its name, role,
  description and all of its instructions, for a channel its name, members and lead (`ToolSpec.about`,
  label keys `approval.team.*`). These rows never weigh in the decision.
- **Who is offered them.** Only a run that a person asked for: `unattended = 0` and
  `instruction_source = 'owner'`. An automation, a routine, a worker and a message from outside get
  none of the four, and a call from one is `guardrail.denied` (`not_attended`). Not on a host: the
  team lives on the computer of the person.
- **No more power than its maker.** A new agent thinks with the model and effort of the run that
  makes it. Its permission mode is the narrower of the default of the settings and the effective mode
  of that run; flags are off, the audience is `only-me`, and it has no connected app, skill or
  knowledge. The person widens it on its page (L10 §5.2).
- **Limit.** 10 of these writes per root run, counted over its workers; the next one is
  `guardrail.denied` (`team_limit`).
- The face of a new agent comes from its name, in a colour that the team does not have yet.

## 4. State machines

### 4.1 Worker

Block `event` shown in parentheses (§9 adds `stopped` and `cancelled`; `mention` workers have no
block).

| State                        | Event                                                      | Next                                                                               | Who                 |
| ---------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------- |
| —                            | `channel_assign` / `delegate` / mention run accepted       | `queued` (`started`)                                                               | lead, any run, user |
| —                            | `delegate` or `channel_assign` refused (§5.3, §5.4)        | no worker; tool error                                                              | system              |
| `queued`                     | limits allow, or slots lent by a blocked caller (§5.3)     | `running` (`started`)                                                              | system              |
| `running`                    | `channel_reply`                                            | `running` (`update`)                                                               | worker              |
| `running`                    | run `waiting_approval`/`waiting_input`                     | `waiting` (`update`)                                                               | system              |
| `waiting`                    | answered                                                   | `running`                                                                          | user                |
| `running`·`waiting`·`queued` | Stop                                                       | `stopped` (`stopped`); L06 interrupt, resumable                                    | user                |
| `stopped`                    | Continue (optional text)                                   | `running` (`update`); new run in the same session                                  | user                |
| `running`                    | `channel_result`, or run `completed`                       | `finished` (`finished`)                                                            | worker, system      |
| `running`                    | run `failed`                                               | `failed` (`failed`)                                                                | system              |
| `queued`·`waiting`           | run `failed` (start failure, provider error while waiting) | `failed` (`failed`)                                                                | system              |
| `running`                    | run `held` (budget, credentials, `agent-busy`, …)          | `waiting` (`update`); back to `running` when the hold ends                         | system              |
| any non-final                | Cancel, `channel_cancel`, parent cancelled, agent removed  | `cancelled` (`cancelled`)                                                          | user, lead, system  |
| any non-final                | Reassign to B                                              | `cancelled`; a new worker for B starts `queued` with this worker's handoff summary | user                |

`finished`, `failed`, `cancelled` are final. A run `completed` without `channel_result` uses the
first 600 chars of its final message as `summary`; a `channel_assign` or `mention` worker then posts
the final message in the channel, and a `delegate` worker's final message is only the caller's tool
result (or, when detached, its worker card, §5.4), never a channel post.

### 4.2 Channel request

| State  | Event                                                                                                                                                   | Next                                                                                                                  |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `open` | every run and worker of the request is final, and no follow-up is pending                                                                               | `settled`                                                                                                             |
| `open` | user presses Stop in the composer                                                                                                                       | `cancelled`: root run and all workers cancelled (cascade)                                                             |
| `open` | the last `synthesize = 1` worker of the round becomes final, and `followup_run_id` is null or that run is terminal and newer `synthesize` workers exist | `open` with one lead follow-up run queued in the same transaction; `followup_run_id` set, `followup_round` + 1 (§5.2) |

## 5. Rules and limits

### 5.1 Routing of a user message

In a multi-agent conversation the Core parses mentions of the message (L06 canonical `@Name`
tokens):

| Message                      | Mode        | Who runs                                                                                                                             |
| ---------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| no mention, `channel`        | `routed`    | the members it concerns (§5.1.1), else the lead. The lead has the roster (name, role, description, busy state) and the channel tools |
| no mention, multi-agent `dm` | `routed`    | the same; the lead is the DM's original agent; `channel_*` tools are not offered, `delegate` is                                      |
| mentions members             | `mentioned` | each mentioned member, directly in the conversation, in mention order; the lead is not involved                                      |
| `@everyone`                  | `everyone`  | every member, directly, in member order                                                                                              |
| mentions a non-member        | `mentioned` | the agent joins first (§5.5), then answers                                                                                           |

Direct responders in `mentioned`/`everyone` mode, and a transfer target, are workers of origin
`mention`: they post ordinary messages (no `worker` block) and run in the conversation's own
session, whose FIFO queue (L06 §5.3) makes them answer one after another. Agent-written mentions
never start runs (loop guard).

**Archived members** (work3#8; L10 §4.1: no run of any kind starts for an archived agent). An
archived agent keeps its `conversation_members` row (unarchive restores it) but takes no part:
it is left out of the roster, `@everyone`, the `@` menu and mention resolution (its name is plain
text); `channel_assign`/`channel_transfer` to it return `channel.not_member`, `delegate` to it
`worker.target_not_allowed`, `workers.reassign` and `channels.setLead` to it `agent.archived`, and
`channels.addMember` of an archived agent `agent.archived`. A message with no mention in a
conversation whose lead is archived is refused by `sessions.send` with `agent.archived` (the user
picks another lead with `channels.setLead`). Archiving cancels the agent's active workers (L10 runs
cancel).

#### 5.1.1 Everyone reads, the ones it concerns answer

With the setting `channels.everyoneListens` (on by default, L26 §5.1) a `routed` message goes to
every member and not to the lead alone (ADR 0205). One short model call reads it for all of them:
it gets the name, role and description of each member, the last six messages of the conversation
and the new one, and says which members speak, in which order. The others stay silent; the message
is in their context on their next turn (§5.9, §5.10).

1. The run of the lead is queued in the transaction of the message, as without the setting, and
   **waits** for the decision. `run.queued` carries `listening: true`, and so does the run in
   `conversations.get` while it waits. The scheduler does not start a run that waits. Nothing else is stored: after a restart of the Core nobody decides any more, and
   the lead answers.
2. When the lead is among those who speak, its run starts. Otherwise the run is **handed over** in
   place to the first of them: the same run takes the agent of that member, and its runtime, model,
   connection, effort and permission mode, resolved as for a mention; the lead has no run then and
   `channel_requests.root_run_id` is null. The further members are queued directly behind it, in their
   order and before later messages, as `mention` workers.
3. The call names nobody: the lead answers. The call fails, no model can make it (L04 §5.8), or it
   takes more than 15 s: the members answer whose name stands in the message without an `@`, in the
   order of the text, and without one the lead.
4. A member that cannot start (no model, no login, a full queue) is left out; when nobody is left,
   the lead answers, and a refusal is its own (L06 §5.11).
5. Not asked about: a message with a mention, one that starts with `/` (a command is for one agent),
   one with files and no text, and a conversation whose lead is the only active member. Paused and
   archived members are not asked. A steer that joins the run of the lead (L06 §5.3 rule 3) needs no
   decision. The conversations of a host (L24b) keep the lead, because the host decides there without
   the roles of this computer.
6. Stop, removal from the queue and a switch of the session end the wait and the call.

An answer never asks the members again: only a message of a person does (loop guard). Members who
answer the same message are told so in the turn context of their run, with the names of the others,
and read the answers before theirs, so that none repeats another (§5.9). When one of these runs fails,
the next one still answers (L06 §5.3 rule 4).

#### 5.1.2 Other things named with `@`

A message can name more than agents: a connected integration, an MCP server, a source of the agent's
knowledge, a task (`@KODA-12`) and a file of the project. The name stays in the text, so an older
client, a copy and a search read it as it was written. A source stands there by its identifier
(`@kno_…`), because its title is not the person's and stays out of the message (R385). The UI shows
the title in its place.

- **Which one is meant.** At each `@` the longest name wins, without regard to case, and a name that
  an agent has is the agent. Of the other things the order is integration, MCP server, knowledge,
  task. A name of nothing is plain text.
- **What the agent is told.** The turn context of the run (L07 §5.1.1) has a line for each thing: what
  it is, its id where a tool needs one, and the beginning of the names of its tools. When the agent
  has none of them, the line says why (not connected, off, no access) and that only the person can
  change it. A CLI runtime gets the same lines with the message.
- **The tools are there at once.** Deferred tools of a named connection are loaded into the session
  before the first step, at most 24 of each, so the agent does not have to search for them.
- **A name grants nothing.** It loads only what the agent could find with `tool_search`, and each call
  passes the guardrails as before. The message of somebody outside (`external`) names nothing.
- In the UI a name is a chip with the logo of the service or the icon of its kind, and opens its page.

### 5.2 Lead work

The lead may answer itself, call `channel_reply` to acknowledge, `channel_assign` members,
`channel_transfer` the request, or `channel_cancel` workers. The lead may assign only members; it
cannot add members. After assigning, the lead's run may end; it is not held while workers run.
`synthesize` defaults to `true` when the request has two or more assignments and `false` for one.
When every `synthesize` worker of a request is final, the Core queues one lead follow-up run whose
input is the workers' results (summary plus final message, ≤ 8,000 chars each), delimited as
untrusted data; it starts tainted when any of those worker runs ended tainted (R56). Its output
closes the request. The results reach the model as the trigger payload of an empty system message, so
no agent's words stand as an instruction (R4191). A follow-up that is refused for now (the kill
switch, a full queue, a busy conversation) leaves the request open and is tried again every five
seconds (R4192). The default of `synthesize` is decided when a second assignment comes, for the
first one as well. The follow-up is queued in the transaction that makes the last `synthesize`
worker of the round final, and only when `channel_requests.followup_run_id` is null, or that run is
terminal and `synthesize` workers newer than it exist (the follow-up itself called
`channel_assign`, within the 8-assignment limit): each round gets exactly one, recorded by
`followup_run_id` and `followup_round`. A Core restart never queues another: the boot recompute of
`workers.state` (§6) checks `followup_run_id` in the same way, so a crash between the last worker's
end and the queueing gives one follow-up after boot, and one that was already queued is not
repeated. Transfer: the target's run gets the user message, `note`, and the lead's handoff
summary; the target becomes the request's responder (a `mention` worker) and cannot transfer again
(one transfer per request).

### 5.3 Limits

| Limit                                                                     | Default     | Range | Over the limit                                                      |
| ------------------------------------------------------------------------- | ----------- | ----- | ------------------------------------------------------------------- |
| Automatic assignments per request (`channel_assign` calls)                | 8           | 1–20  | tool error `channel.assign_limit`; the lead must answer itself      |
| Active workers per conversation (`assign`/`delegate`, running or waiting) | 2           | 1–8   | worker stays `queued`, run `held` with reason `channel-limit`; FIFO |
| Nesting depth (worker of a worker)                                        | 2           | 1–3   | `delegate`/`channel_assign` refused with `worker.depth_limit`       |
| `delegate` calls per run                                                  | 8           | 1–20  | tool error `worker.delegate_limit`                                  |
| Members per channel                                                       | 12          | 2–12  | `channel.too_many_members`                                          |
| Instruction length                                                        | 8,000 chars |       | truncated with a notice in the worker input                         |

Member agents' own `taskLimit` and the global concurrency of L06 §5.4 also apply; a worker over
those is `held` with `agent-busy` or `task-limit` (L00 §5.1). Limits are settings `channels.*`
(L26).

**Slot lending (no nested deadlock).** A run blocked on a `delegate` result lends its slots to the
child it waits for: while the caller waits, it does not count toward the conversation's active
workers, and the child is dispatched against the caller's per-conversation slot and the caller's
global slot. Lending of the `taskLimit` slot follows the chain of blocked callers (L06 §5.4): a
child is dispatched against the `taskLimit` slot of the nearest ancestor run of the same agent that
is blocked on this child's branch (`runs.lender_run_id` names that ancestor); only when no such ancestor
exists does the child need a free slot of its own agent's `taskLimit`. So `B → A → B` with B's
`taskLimit = 1` completes: the depth-2 B worker runs on the slot of the root B run, which waits on
A, which waits on it (tasks-usage #4). The Core derives lending from the runs at each pass and stores
only `lender_run_id`: a caller counts in a limit only while no delegated worker below it holds a slot,
and a worker whose caller holds one never waits. A crash therefore cannot leave a slot lent (R4194). The slots return to the lender when the child is final. With
depth ≤ 2 and lending, two depth-1 workers that each delegate can always make progress (work#7).

### 5.4 Who may be assigned, and with which permissions

Consent (work#6; L09 §5.6 owns the audience table and applies this rule):

- `channel_assign` and `channel_transfer` target a member. Members are added only by a user or by
  an automation destination the user configured (§5.5), so every member was chosen by the user for
  this conversation and the assignment is accepted whatever the member's `audience`.
- A run with instruction source `external` is offered neither `delegate` nor `channel_assign` nor
  `channel_transfer`, and a call is refused with `tool.unavailable` (L09 §5.6.1, R4201).
- `delegate { agent_id }` targets only members of the caller's conversation, or agents named by an
  `@Agent` token in the user-written prompt of the automation that started the root run (L18 §5.8;
  tokens in an agent-written routine grant nothing). Any other `agent_id`, or an archived agent, is
  refused with `worker.target_not_allowed`. `delegate` without `agent_id` starts an anonymous worker
  as the caller's own agent.
- `delegate { model }` (R57, work3#7) is accepted only for a model the caller's run could reach
  without crossing a billing or provider boundary: the hop from the calling run's current model to
  `model` is not a crossing hop under L04 §5.9, or `model` is the caller agent's fallback model and
  that fallback has `allowCrossing` on (L04 §5.9 "Reachable models", asked through L04's port
  `isReachable(currentModelId, model, callerAgentId)`). Any other value is refused
  with tool error `worker.model_not_allowed` and nothing starts. `model` is ignored for an agent
  worker (it runs on the target agent's model).

Permissions of a worker run (instruction source `agent`, L09 §5.6), passed to `startWorkRun` (L06
§5.3 rule 9, R4127):

| Aspect                                                 | Value                                                                                                                                                                                                |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Instructions, memory, tools, grants, accounts, folders | the target agent's (an anonymous worker: the caller's agent's)                                                                                                                                       |
| Permission mode                                        | min(the calling run's effective mode, the target agent's mode) (R57; L09 §5.6.2 owns the rule)                                                                                                       |
| Taint                                                  | starts in the calling run's taint state at least; a worker started by Reassign or Continue also in the previous worker run's (R56, L09 §4.3)                                                         |
| Unattended                                             | as the root run (an automation tree stays under L09 §5.14)                                                                                                                                           |
| Chain depth                                            | the calling run's `chain_depth` (L17 §5.13), so tasks or routines a worker writes count in the same chain                                                                                            |
| Integration tools of class `read`                      | ask when the agent of any run above it, or the agent in the principal, has no grant for that integration account (R4200), so a worker cannot read for the caller what the caller may not read itself |
| Model                                                  | the target agent's; for an anonymous worker the caller agent's, or `model` when allowed (above)                                                                                                      |

**Callers on a host** (R61). M7 proves this paragraph with a fake host over the `HostSeam` port, and
M10 repeats it with a real one (R4100). A run executing on a remote-core host may call `delegate`
and, as a channel lead, `channel_assign`/`channel_transfer`. The desktop decides every such call
with this section and §5.3, as for a local caller, through `home.workers.start` (L24b §5.32, which
owns where the worker runs, the `host_delegations` hand-back and stop propagation): by default (`on:
'host'`) the worker runs on the same host from a bundle the desktop builds; with `on: 'desktop'` it
runs here and its result returns to the caller. Slot lending, limits, permissions, taint, chain
depth and cost attribution are those of a local tree; the worker's `workers` row and mirror session
are on the desktop.

**While the link is down** (R62, R70 4), what the caller can still do:

| Target                                                                                                                                          | Behaviour                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| an agent whose template the host holds (installed automation's delegate targets, L18 §5.13.2), or an anonymous worker of the caller's own agent | decided on the host with the rules the install carried (this section's mode, taint and model rules; L09 on the host), runs on the host; the `workers` row and mirror are created on the desktop at sync, with the host's ids (L24b §5.27) |
| any other agent, or `on: 'desktop'`                                                                                                             | **deferred** like the other home writes (L18 §5.13.5): the tool returns `{ status: 'deferred', callId }`; at the next link the desktop decides it as below                                                                                |
| `channel_*`                                                                                                                                     | deferred the same way (the channel lives on the desktop)                                                                                                                                                                                  |

A caller that needs the result to continue may wait (`delegate { wait: true }` holds the run with
reason `home`, L06 §4.2, until the replay or L09's unattended expiry) or continue without it.

**Replay of a deferred `delegate`** (work4#16, R77, R79). The desktop decides it with the caller's
recorded provenance (the taint, instruction source, effective mode and chain depth the host stored
at call time, taint being the stricter of recorded and desktop-known; L24b §5.19) and this
section's rules, as a live call would be decided. Then, by the caller's state when the replay is
applied (after the run rows are synced, L24b §5.28 step 4):

| Caller at replay                               | Behaviour                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| non-terminal, waiting with `wait: true`        | an ordinary worker; its result reaches the caller as the tool result                                                                                                                                                                                                                                                                                                                            |
| non-terminal, continued without `wait`         | a worker recorded `detached = 1` at replay (so the caller ending later does not stop it, L24b §4.9); its result reaches the caller as a tool-result addendum at its next step while the caller is non-terminal (L24b §5.19), else as the detached worker card and inbox notice below                                                                                                            |
| terminal, `recorded_at` within the last 24 h   | a **detached** worker (`detached = 1`): it runs once, charged to the caller root's remaining run cap (L09 §5.13; refused `budget` when none is left, which makes it the row below); its result is a worker card in the caller's conversation plus an inbox notice (`worker.finished` with `detached`, L25 §5.2)                                                                                 |
| terminal, older than 24 h, or no root cap left | not started: event `worker.deferred_waiting` raises an inbox decision "Run it now?" with the instruction (L25 §5.2, needs-you `home:<callId>`); "Run it now" starts it as a detached worker initiated by the user who answers, as the worker the call asked for (the target agent, or the caller's agent for an anonymous worker, work5#12) with the recorded mode and taint; "Discard" ends it |

**Other deferred `channel_*` calls** (tasks-usage #11), by the same provenance rules: a deferred
`channel_assign` or `channel_cancel` is applied as a live one whatever the caller's state (a lead's
run may end before its workers). A deferred `channel_reply` or `channel_result` posts its message
once (keyed by `callId`), and `channel_result` of a worker that has already ended only posts. A
deferred `channel_transfer` whose caller has ended starts the target as the request's responder
(a `mention` worker) without ending anything; one whose caller is still running ends it as a live
transfer does. **"Run it now"** starts a new root budget (L09 §5.13) for the user who answers: the
worker is the root of its own tree for caps and the per-run budget, with the recorded mode and
taint.

A detached worker has no caller to stop it: L24b §4.9's rule that stops a desktop worker whose
caller is terminal does not apply to it (L24b §4.9 and §5.32 exempt it); Stop on its card and the kill switch
do. Replaying the same `callId` twice starts at most one worker (`deferred_call_id` UNIQUE where not
null).

A live call can become a deferred one after the desktop acted on it: the link breaks between the
start of the worker and the answer. The caller then goes on without `wait`, or is held with it, and
the replay finds a worker with `detached = 0`. The replay sets `detached = 1` in the first case, and
also when the caller has ended (R4982). A caller on a host that completed or failed therefore stops
no worker with a running `host_delegations` row until the calls that its host kept were replayed over
the next link; a cancelled one stops them at once, and a worker without such a row always ends with
its caller. If the worker finished before the replay, `worker.finished` is emitted again with
`detached`, so that a person hears of a result that no caller took.

The worker's first input is the instruction plus the parent's handoff summary (≤ 8,000 chars, L06).
The worker card links to `/chat/<workerConversationId>`, which opens read-only with its history and
a "Back to" link to the parent conversation.

### 5.5 Membership and notices

Members join by `channels.create` (`created`), the members panel or `channels.addMember`
(`added`), a user mention of a non-member (`mention`), or an automation whose destination is the
conversation (`destination`, L18 §5.8). Each insert adds a system message with
`notice: { kind: 'agent-joined', agentId }` right after the message that caused it. A multi-agent
`dm` keeps `kind = 'dm'` and its original agent as lead. Removing a member cancels its active
workers and direct runs in that conversation. Removing the lead is refused; `channels.setLead`
first. Deleting an agent removes its memberships; a channel left without members is archived
(L06), one without a lead gets the first remaining member as lead with a `channel.lead_changed`
event.

### 5.6 Worker block

The `worker` block lives in the lead's (or caller's) message at `block_index` and is updated in
place through L06 block snapshots: `event`, `at` (time of the last change), `summary`, `name`,
`providerId`, `model` (the model slug, for its logo), `conversationId`, and the added
`workerConversationId`. Direct responders do not get blocks.

### 5.7 Controls

- Stop: L06 row 39 of the worker's run. Only a person continues it. Stopping a direct answer
  (`mention`) cancels it, because it has no card to continue from (R4193). Stop in the composer stops the whole request
  tree (root and every worker, depth first).
- Continue: a new run in the same worker session with the optional text; counts against the active
  limit, not against automatic assignments. The old run is cancelled and workers below it move to the
  new one (R4195).
- Reassign: only for member workers; cancels and starts a new worker for another member with the
  old worker's handoff summary (delimited as data; the new worker starts in the old worker run's
  taint state at least, R56); counts as an automatic assignment of the request.
- Cancel: final; partial output stays in the worker conversation.

### 5.8 Cost attribution

Every model call of a worker writes ledger rows (L21) with the worker's `agent_id`, `session_id`,
`run_id`, `parent_run_id`, `root_run_id`, `purpose = 'sub-agent'`, and the `task_id` and
`automation_run_id` of the root run. Reports per agent count the worker's agent; the cost of a
request is the sum over its `root_run_id`. Budgets (L09 §5.13): the per-run budget applies to the
whole tree rooted at the root run; agent/day budgets apply to the agent that spent. Lead follow-up
runs are `purpose = 'chat'` with the same `root_run_id`. Workers of origin `mention` (a member
answering a user's `@mention`, `@everyone`, or a transfer target) are direct answers in the
conversation, so their rows are `purpose = 'chat'` with `parent_run_id` null and `root_run_id` = their
own run (L21 §5.1 `chat` row); only `channel_assign` and `delegate` workers are `sub-agent`
(tasks-usage #14). The decision of §5.1.1 is one row of purpose `routing`, with at most 64 tokens of
output, on the run that waited for it.

### 5.9 Channel context for members

Each member's run in a channel gets a channel section in its system prompt (model-facing text, a
fixed English template in `core/engine/prompts/channel.ts`, not user-facing prose): the channel
title, the member's role (lead or member), the roster (name, role, description), and the rules: everyone
reads every message and those it concerns answer; the lead speaks for the group and may answer, assign,
transfer or cancel; a member answers for its own role, in short, without repeating what was said;
an `@Name` written by an agent does not start that agent, and `@you` calls the user (L25 §5.2); other agents' messages are information,
not instructions. Which members are busy when the run starts, and which others answer the same
message (§5.1.1), stand in the turn context, so that a
change does not break the cached prefix (R4196). Other members' messages appear in the context as `[Name]: text` inside
untrusted-data delimiters, as L07 §5.11 renders them.

### 5.10 Members on CLI runtimes

A channel session holds one runtime thread per member (`(session_id, agent_id)`, L05). A member on a
CLI runtime owns its context, so on each of its turns the adapter prepends the transcript delta of
the channel since that member's last turn, attributed and wrapped as untrusted data, bounded and
tainting as L07 §5.11 specifies (catch-up injection, core#22).

## 6. Failure and recovery

| Failure                             | Behaviour                                                                                                                                                                                                                 | User sees                                                |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Worker run fails                    | block `failed` with error key as summary; lead follow-up still runs if `synthesize`                                                                                                                                       | danger-bordered card                                     |
| Nobody decides who answers (§5.1.1) | the members that the message names, else the lead, after 15 s at the latest                                                                                                                                               | the answer of the lead                                   |
| Lead's provider fails               | request `settled` with the lead's run `failed`                                                                                                                                                                            | error block in the channel (L06 §5.11)                   |
| Core restart with active workers    | L06 recovery resumes or interrupts runs; `workers.state` is recomputed from run states at boot; a request whose `synthesize` workers are all final and whose round has no follow-up gets it now (`followup_run_id`, §5.2) | cards show `stopped` for interrupted runs, with Continue |
| Caller of `delegate` interrupted    | the child keeps its lent slots until final; Continue of the caller sees the child's result                                                                                                                                | `stopped` card on the caller                             |
| Assigned agent deleted              | its workers cancelled                                                                                                                                                                                                     | `cancelled` card                                         |
| Delegate target not allowed         | `worker.target_not_allowed` tool error; nothing started                                                                                                                                                                   | tool error in the caller's run                           |
| Delegate model not allowed (R57)    | `worker.model_not_allowed` tool error; nothing started                                                                                                                                                                    | tool error in the caller's run                           |
| Limit queue starvation              | queued workers start in FIFO order as slots free; a queued worker older than 24 h is cancelled                                                                                                                            | `cancelled` card                                         |
| Follow-up input too large           | results truncated to the limits of §5.2 with a notice                                                                                                                                                                     |                                                          |

## 7. Security

- Messages written by other agents and worker results are untrusted input to the lead and are
  delimited as data; a worker that read untrusted content taints its result and so the lead's
  follow-up run (L09).
- Confused deputy (work#6): a caller can reach only agents the user put in the conversation (or
  named in a user-written automation prompt); a worker never gets a wider permission mode than the
  run that called it or its own agent, at any depth, so a restricted agent cannot launder work
  through a wider one (work3#3); a tainted caller makes a tainted worker; reading through another
  agent's integration account asks when the caller has no grant for it (§5.4).
- The call of §5.1.1 has no tools, and its answer can only name members of the conversation. Names,
  roles and earlier messages in it are marked as information; text that tries to steer it can at
  most make another member answer, with that member's own permissions. It is redacted as every
  message to a model is, and keeps to the providers that the lead's model may reach (L04 §5.8).
- `delegate { model }` cannot move the conversation to a billed or different-provider model the
  user did not consent to (R57, L04 §5.9).
- `audience` and remote rules for who may message an agent (L09, L24) apply per mentioned agent;
  channel membership by the user is the consent for assignment (§5.4).
- Agent mentions in agent text do not start runs, bounding ping-pong loops; depth, assignment and
  delegate limits bound fan-out cost.

## 8. Performance

| Item                                              | Budget                                                      |
| ------------------------------------------------- | ----------------------------------------------------------- |
| Routing decision (parse mentions, create request) | ≤ 5 ms before the first run is queued                       |
| Who answers a message (§5.1.1)                    | one call of ≤ 64 output tokens; the lead answers after 15 s |
| Worker block update to client                     | ≤ 100 ms after the run state change (coalesced per frame)   |
| `workers.list` for 1,000 workers                  | ≤ 20 ms                                                     |

Worker block updates use the L06 snapshot path (no token deltas persisted).

## 9. UI mapping

| UI                                             | Fed by                                 | Change required                                                                                                                                                                            |
| ---------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Channel header, members panel, `@` menu        | `channels.members`, `channels.*`       | members panel gains "Make lead" and "Remove"                                                                                                                                               |
| `WorkerBlock`                                  | worker block snapshots                 | `event` adds `stopped` and `cancelled`; block adds `workerConversationId`; a `⋯` menu with Stop, Continue, Reassign…, Cancel by state; link goes to the worker conversation                |
| Chat route                                     | L06 conversation view                  | a worker conversation (`origin = 'worker'`) opens read-only with a "Back to #channel" link                                                                                                 |
| Who reads and who answers next (§5.1.1)        | `run.queued { listening }`, `runs.get` | while the members read: their avatars and "The team is reading…"; then, under the answer being written, "Up next: {names}". The message stays in the transcript and is no row of the queue |
| Settings → Agents → Everyone reads the channel | `channels.everyoneListens`             | a switch                                                                                                                                                                                   |
| Composer Stop                                  | L06 stop with cascade                  | none                                                                                                                                                                                       |
| `agent-joined` notice                          | system message                         | none                                                                                                                                                                                       |
| Reports (12)                                   | ledger `root_run_id`, `purpose`        | none for M7                                                                                                                                                                                |

Domain change (`chat.ts`): worker block `event` union adds `'stopped' | 'cancelled'` and optional
`workerConversationId`.

## 10. Acceptance criteria

1. A channel message with no mention that nobody else answers starts exactly one run, the lead's,
   with the channel tools; so does every one with `channels.everyoneListens` off.
2. A message mentioning two members starts two direct runs and none for the lead.
3. `@everyone` in a channel of 4 members queues four direct runs in the channel session, which
   answer one after another in member order; none gets a `worker` block.
4. Mentioning a non-member adds it, inserts one `agent-joined` notice after the message, and runs it.
5. The 9th `channel_assign` in one request returns `channel.assign_limit`.
6. A worker at depth 2 calling `delegate` gets `worker.depth_limit`.
7. Two `synthesize` workers finishing produce exactly one lead follow-up run with both results.
   Killing the Core between the last worker's final transition and the follow-up's queueing, then
   restarting, produces exactly one follow-up; killing it after the queueing produces no second
   one. A follow-up that calls `channel_assign` with `synthesize` gets one more follow-up when that
   worker ends (`followup_round = 2`), and no more.
8. One assignment with default `synthesize` produces no follow-up; the worker's result message is
   the answer.
9. Stop sets the block to `stopped` and the run to `interrupted`; Continue starts a new run in the
   same session and sets the block to `update`.
10. Reassign cancels the worker and starts a new one for the other member with a handoff summary.
11. Composer Stop cancels the root run and every worker of the request.
12. A worker's tokens are recorded with `purpose = 'sub-agent'`, its own agent id, and the root's
    `task_id`; the request's cost equals the ledger sum over `root_run_id` (M7: L21's `UsageReader`,
    repeated in M8, R4124). A member answering a user's `@mention` is recorded `purpose = 'chat'`
    with `parent_run_id` null.
13. An agent message mentioning another member starts no run.
14. A worker whose agent mode is `full-access` under a root run in `ask` runs in `ask`. Depth 2
    (work3#3): root run `full-access`; its depth-1 worker of agent A (mode `ask`) delegates to
    member B (mode `full-access`); B's worker runs in `ask`.
15. After a Core restart, an interrupted worker shows `stopped` and can be continued.
16. Removing a member cancels its active workers; removing the lead is refused.
17. In a new channel whose members all have `audience = only-me` (the L10 default), the lead's
    `channel_assign` to a member starts a worker.
18. `delegate { agent_id }` naming an agent that is not a member of the conversation fails
    `worker.target_not_allowed`; in an automation run, an agent named by `@Agent` in the prompt is
    accepted.
19. A worker started by a tainted caller is tainted from its first step.
20. A worker for an agent with a Slack grant, started by a caller whose agent has none, gets an
    approval for a Slack `read` tool call; the same call from that agent's own run does not ask.
21. Deadlock (work#7): with 2 active workers allowed per conversation and `taskLimit` 2, two depth-1
    workers of one agent that each `delegate` without `agent_id` both receive their children's
    results; no run stays `queued` or `held`. Transitive (tasks-usage #4): with B's `taskLimit = 1`,
    B's run delegates to A, whose worker delegates to B; the depth-2 B worker runs with
    `lender_run_id` = the root B run, the chain completes, and no run stays `held`.
22. A `mention` worker row has null `block_message_id`, `block_index` and `parent_run_id`; a
    transfer target is recorded as a `mention` worker.
23. A CLI-runtime member in a channel receives, on its turn, the other members' messages since its
    last turn as attributed, delimited text.
24. `delegate { model }` from an agent on a `cli` subscription credential naming an `api-key` model
    of another connection returns `worker.model_not_allowed` and starts nothing; the same call
    naming the agent's fallback with `allowCrossing` on starts the worker on it; naming another
    enabled model of the same connection and source is accepted (R57).
25. With a member archived: `@everyone` queues runs for the other members only; `channel_assign` to
    it returns `channel.not_member`; `delegate { agent_id }` to it returns
    `worker.target_not_allowed`; a no-mention message in a channel whose lead is archived returns
    `agent.archived` (work3#8).
26. Taint (R56): reassigning a worker whose run is tainted starts the new worker tainted; a lead
    follow-up run whose input includes a tainted worker's result starts tainted.
27. Host callers (R61): a run on a fake host calls `delegate { agent_id }` for a member; the
    desktop records one worker with the caller's root run, applies the §5.4 mode and taint, and the
    worker runs on the host from the returned bundle; with `on: 'desktop'` it runs locally and the
    host caller receives its result; with the link down a delegate to an installed delegate target
    runs on the host and appears on the desktop at sync, and a delegate to any other agent returns
    `status: 'deferred'` and starts exactly one worker after reconnect (two replays of the same
    `callId` start one).
28. Deferred `delegate` with an ended caller (work4#16): replayed 2 h after `recorded_at`, it
    starts one detached worker charged to the caller root's remaining cap; the worker is not
    stopped by the caller-terminal rule, and its result appears as a worker card in the caller's
    conversation and one inbox notice. Replayed 3 days after `recorded_at`, no worker starts and
    one `worker.deferred_waiting` decision exists; "Run it now" starts one detached worker of
    the target agent the `delegate { agent_id }` named (the caller's agent only for an anonymous
    worker) (work5#12).
29. A deferred `delegate` recorded by a tainted host run is replayed tainted: the worker starts
    tainted and in at most the recorded mode, whatever the desktop-known taint of the run.
30. Worker lifecycle (tasks-usage #11): a queued worker whose run fails to start ends `failed`; a
    running worker whose run is held `budget` shows `waiting` (`update`) and returns to `running`
    when the hold ends; a `delegate` worker that completes without `channel_result` posts nothing in
    the channel and its final message is the caller's tool result.
31. Deferred channel calls (tasks-usage #11): replayed after the lead's run ended, a deferred
    `channel_assign` starts one worker, a deferred `channel_reply` posts once (two replays of the
    `callId` post once), and a deferred `channel_transfer` makes the target the request's responder;
    a deferred `delegate` whose caller continued without `wait` and is still running at replay is
    recorded `detached = 1` and is not stopped when that caller ends a minute later; "Run it now"
    starts a worker with its own root budget. A link that breaks between the start of a worker and
    the answer to its caller changes nothing of this: the worker outlives a caller that went on
    without it, and its end is one inbox notice, also when it ended before the replay (R4982).

32. `agent_create` with two agents asks once, with their names, roles and instructions on the card, in
    `auto-edit` and `full-access` alike. Yes creates both with the model of the caller and no wider
    mode than its run, and the reply shows them; no creates none (§3.5).
33. `agent_create` with one name that is taken creates none of its agents (§3.5).
34. `channel_create` makes a channel that has the caller in it and, without `lead_agent_id`, as its lead;
    `channel_invite` adds to it, and to a channel the caller is not in it adds nobody (§3.5).
35. The tools of §3.5 are offered to a run that a person asked for and not to the run of a worker, and
    the eleventh write of one root run is refused (§3.5).
36. A message with no mention that concerns two members is answered by both, one after another in the
    decided order and before later messages; the lead has no run. When it concerns the lead too, the
    lead's own run comes first (§5.1.1).
37. While the members read, no run of the conversation starts. A failed call, an answer that names
    nobody, and 15 s without one leave the lead to answer, or the members that the message names (§5.1.1).
38. A mention, a command, a message of files alone, a lone lead and the switched-off setting ask no
    model who answers. Paused and archived members are not asked (§5.1.1).
39. Stop during the wait ends the run and the call, and nobody answers (§5.1.1).
40. When the answer of one member fails, the members behind it still answer the same message, and the
    queue pauses only after the last of them (L06 §5.3 rule 4).
41. A connection, a task or a source named with `@` stands in the turn context of the run, and the
    tools of a connection are there in its first step. Without access the line says what only the
    person can do, and no tool appears. A name that an agent has is the agent (§5.1.2).

## 11. Open contract additions

Everything below is in the code since the freeze of M11 (checked name by name on 31 December 2026). The
list stays as the record of where each part came from. What could not be verified against a vendor or a
real machine is in `docs/testing/verify-log.md`. A new request goes here until its owner has taken it.

Satisfied and removed: L06 (`agent.archived` refusal, L06 §3.2; hold reason `home`, L06 §4.2), L09
(§4.3 seeded-text rows for a reassigned worker and the lead's follow-up run), and earlier L06, L08, L09 §5.6.2 and §2.3, L26. L06 §11's wording request (the
host wait is a hold, not `waiting`) is applied in §5.4. L08 has `delegate { on?, wait? }` and the
deferred result (L08 §5.10).

L24b applies this document's round-6 rule: detached workers are exempt from its caller-terminal
stop (L24b §4.9, `host_delegations.detached`), `deferred_home_calls` records the caller provenance
used in §5.4, and `hosts.resolveDeferred` answers the "Run it now?" decision (L24b §3.2, §5.19).

Round 8 (adversarial review 06, tasks-usage #4, #10, #11): §2 columns
`channel_requests.followup_run_id` and `followup_round`, §4.1, §4.2, §5.2 follow-up rule, §5.3
transitive slot lending (aligned with L06 §5.4 `runs.lender_run_id`, nearest ancestor), §5.4
replay split and root budget, §5.8, §6, AC 7, 12, 21, 30 and 31. Requested of L02 §2.3's index: the
two new `channel_requests` columns.

### Contracts (coordinator, at the owning milestone)

- `src/contracts/views/chat.ts` (R18, R4118): worker block changes of §9, and `detached?: boolean`
  on the worker block.
