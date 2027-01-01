# 0202. Agents that add to the team

## Context

A person asks an agent for a team: "I need somebody for the texts and somebody who
checks them, in one channel". Until now the agent could only say where to press. An
agent that makes agents is also how a prompt injection would stay: a new agent has
instructions that run later, and being in a channel is the consent to be given work
(L09 §5.6.2).

## Decision

Agents get four tools: `team_list`, `agent_create`, `channel_create` and
`channel_invite` (L19 §3.5). Each write asks the person, in every mode and without
"Always allow", and the card shows what will exist, down to the last word of the
instructions, in place of the name of a tool.

- All agents of one request are one call and one question. Five questions for five
  agents teach a person to press Yes without reading.
- A new agent is never wider than its maker: same model, the narrower of the two
  modes, no flags, no apps. Widening stays on the page of the agent.
- Only a run that a person asked for has the tools. An automation, a worker or a
  message from outside does not see them, so nothing that arrives by mail can ask.
- There is no tool that changes or deletes an agent. Undoing is one press on a page,
  and a change of instructions by an agent would be a change nobody reads later.

A tool can now say what its card shows (`ToolSpec.about`). The rows are for the
person only: no rule, no pattern and no reason reads them.

## Consequences

A card of five agents is long and scrolls. That is the price of an honest Yes. The
tools are absent on a remote host, because the team lives on the computer of the
person. Ten writes per request are enough for a team and stop a loop.
