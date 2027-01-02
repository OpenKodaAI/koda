# 0213. The inbox has what waits, not what was decided

## Context

The owner opened the inbox and saw nine rows "Iris asks to use a tool: commandExecution". All of them had
been answered ten hours before. Each request was an item of its own, an answer marked the item read, and a
read item stayed for 30 days. So the more a person decided, the longer their inbox became, and the two
rows that mattered stood between them.

Four things came together:

- **Read and over were one state.** "I have seen it" and "there is nothing left to do" both set `read_at`,
  so an answered request moved to "Earlier" as if it were news.
- **One request, one row**, because a request had no coalesce key.
- **The name of the call.** The title took `tool_name`, and a CLI calls every command
  `commandExecution`. The command was in the approval the whole time.
- **What was on screen rang as well.** A question in the chat in front of the person had a row too.

Options for the first:

1. **Delete the item when it is over.** Nothing to explain, but its notification is withdrawn through the
   item, an event that is delivered twice would make it again, and a running undo could not find it.
2. **Keep it read, and hide read decisions in the lists.** Each list, count, filter and later reader
   has to know the exception, and the same is true for holds, forms, pushes and lost hosts.
3. **A state of its own, settled.** One column, and one condition in the place that says what a list
   shows.

## Decision

Option 3. `inbox_items.settled_at` says when the subject of an item was over. Everything that used to mark
an item read because of its subject settles it now: an answer, an expiry, the end of a run, a host that is
back, a push that was sent. Only a person, or a screen that they have in front of them, marks an item read.

**The inbox is for four things**: something that waits for the person, something that failed and needs a
look, a mention, and the result of work that they did not watch. "Earlier" has what they read of these in
the last 7 days, at most 50 rows, and "Clear" empties it. The record of decisions is the card in the chat,
the run and the log of L09 §5.17, which are complete and were so before.

**The requests of one agent in one conversation are one item.** It is written from the approvals that are
pending, not from counting events, so an answer, an expiry, a restart and a missed event all lead to the
same row. Several requests have no buttons in the inbox: a row that stands for three commands cannot say
what "Allow" means. It opens the conversation, where each has its own card.

**The title is built in the Core from the details of the approval**, which were redacted when they were
stored. So the inbox, the list of what waits, the tray, the notifications and the phone say the same
thing, and none of them needs a table of the names that CLIs use.

**A question on screen is left out of the lists of the desktop and not marked as anything.** When the
person looks elsewhere without an answer it is there again. What counts for the badge, the escalation
and the phone does not change.

## Consequences

- An answer cannot be looked up in the inbox any more. `InboxItem.decision.resolvedOptionId` stays in the
  contract and is not set.
- The number of a tab is the number of rows under it. `needsYou.count` is the number of things that wait,
  so the two differ when several requests share a row or one was put off.
- The migration deletes answered requests and all but the newest read item of a subject. They are gone
  for good; the approvals, runs and decisions they were about are not touched.
- Retention has one more step, and a settled item stays one day so its notification can be withdrawn.
