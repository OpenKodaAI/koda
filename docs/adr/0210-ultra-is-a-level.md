# 0210. Ultra is a level of effort

## Context

The ladder of effort ended at `max`. Codex lists more for most of its models:

- **`ultra`** is a value of `turn/start.effort`, next to `low` … `max`. The model thinks as at
  `max`, and the program hands parts of the work to helpers by itself
  ([subagents](https://learn.chatgpt.com/docs/agent-configuration/subagents.md)).
- **`persistent`** is another value of the same field, for one model. The agent goes on for hours
  and starts its next step without a message
  ([long-running work](https://learn.chatgpt.com/docs/long-running-work.md)). The vendor's own app
  has it as a separate switch and not in the list of levels.

Koda kept the levels it knew and dropped the others without a word, so a person with the
subscription could not choose Ultra. The API of OpenAI has neither value. Claude Code has a setting
with a similar name, which turns on workflows. It is not a value of `--effort`.

Options:

1. **A switch beside the slider**, "work with helpers". It says what Ultra is, but the program has
   no such switch: Ultra is one value with a fixed depth of thought. The switch would be dead at
   every level but the last.
2. **Free levels by name**, whatever a program lists. Nothing would be missed again. But Koda has to
   compare levels when a model is replaced, and a name alone has no place on a ladder. A value such
   as `persistent` would appear as if it were more thought.
3. **`ultra` as the level above `max`.**

## Decision

Option 3. The program itself puts `ultra` above `max` in one list, and the person looks for it
there. Three rules keep it apart from an amount of thought:

- **It is offered where the program lists it**, and nowhere else. No family of a vendor's API maps
  it, so it cannot reach an API that would refuse the call.
- **No other level becomes `ultra`.** When a model lacks the saved level, the nearest one is taken,
  and helpers that nobody asked for cost a multiple. `ultra` itself becomes the highest level of a
  model without it.
- **The control says what it does**: a drawing of its own, and one line about the helpers and what
  they use of the plan.

`persistent` is not offered. An agent that goes on by itself for hours has to fit the budgets, the
approvals and the stop switch of Koda first, and automations are the way to do that today.

## Consequences

- A level that Koda does not know is still left out. The model stays, with the levels that are known.
- The `CHECK` on `model_defaults.effort` has the ladder in it, so a new level needs a migration
  (L04 §2.9). Agents, conversations, runs and automations store the level as text.
- The helpers of Codex run inside of its turn. Their approvals and their use count for that turn
  (L05 §5.6).
- An older Koda that opens an export with `ultra` refuses that value.
