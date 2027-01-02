# 0209. One gate for the bridge

## Context

An agent on Codex tried to create another agent. The call ended at once, the chat showed
"This action was interrupted when Koda closed.", and the agent told the person that the
authorization had been refused. Koda was open and nobody had been asked.

An agent that runs in a CLI reaches Koda's tools through one MCP server of Koda, the
bridge. Koda decides about each call there: the mode, the rules of the person, the
budgets, the taint and, if needed, a question in the chat. Each CLI has a gate of its own
in front of that one. Codex asks its client before it calls a tool of an MCP server that
has no approval mode. The adapter did not know that question and answered with an error of
the protocol, which Codex reads as a no of the person.

The same happened in quieter ways. Codex gives a tool 300 seconds, which is less than a
person who is away needs. In `full-access` Koda told Codex never to ask, and a Codex that
may not ask refuses each tool that needs a yes.

Options:

1. **Answer the question of the CLI, and decide again when the call arrives.** Two
   decisions about one action. The person sees two questions, or the first answer has to
   be kept for the second, which is a grant that lies around.
2. **Let the CLI decide for the bridge.** Koda would lose the rules, the budgets and the
   record of its own tools.
3. **Let each CLI pass the bridge through, and decide once, in Koda.**

## Decision

Option 3. Every CLI is told that the server `koda` needs no approval and has more than a
day for a call. Koda's decision at the bridge is the only one for its own tools. L05 §5.6
has the field of each CLI.

**This opens nothing.** The bridge still asks what it asked before, with the same rules. A
CLI passes only the server that Koda writes into its configuration, by name. For the
CLI's own tools, and for the servers that a person added to the CLI, the CLI still asks
and Koda still answers.

**A question of a CLI is always answered in its own terms.** An error of the protocol is
never the answer to a question that Koda understands, because the CLI gives it to the
model as a refusal of the person. What Koda does not know it asks the person about, as an
action that may do anything.

**Codex may always ask.** `full-access` uses `on-request`. Koda answers yes for what that
mode allows, and its hard limits stay in force.

**A failure says what failed.** The model reads Koda's own reason and the row shows it. "Koda
closed" is said only by the recovery after Koda closed.

## Consequences

- A change of a vendor's protocol can add a question that Koda does not know. The fixture
  of the requests of Codex has to be compared with the schema of each new version
  (`docs/testing/manual-checklist.md`).
- In ACP no field says which server a call belongs to. An agent that asks for its MCP calls
  asks about those of Koda too, and the person can see two questions.
- A call that waits for the person keeps a connection and a process open for as long as
  the approval lives.
