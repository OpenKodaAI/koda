# 0208. A mode chosen in a chat holds there

## Context

The composer has a menu: "What the agent may do without asking". A person opened it, chose Full
access, confirmed a dialog about what Koda cannot enforce, and the agent still asked for every
command. The menu showed Full access all the time.

The effective mode is the lowest of several (L09 §5.1), and one of them is the mode on the page of
the agent. A new agent asks first, so in the chat of a new agent the menu could only lower. Nothing
said so. A test through the whole Core failed for each of the four places where a person can set a
mode, and this one was the largest hole.

The cap was not an oversight. `conversations.permission_mode` is an ordinary column. Whoever can write
to the database file could set it, and so a program that an agent runs could give that agent Full
access. The mode of the agent is signed with the key of the vault (L03 §5.14), so it was the
ceiling.

Options:

1. **Take the cap away.** The menu works, and one line of SQL gives every agent everything.
2. **Let the menu write the mode of the agent.** It is signed already. But the choice then holds in
   every chat, every task and every automation of that agent, which nobody asked for in a menu of
   one chat.
3. **Show the menu as it is: it can only lower.** Honest, and not what the person wants. They would
   go to the page of the agent and open all of its work for the sake of one chat.
4. **Sign the choice of the chat.**

## Decision

Option 4. When the person at this computer chooses a mode in a chat, Koda writes one signed row for
each agent of the chat whose own mode is lower: this chat, this agent, this mode. The row raises the
ceiling for the runs of that chat and for nothing else. Without a valid signature it does not exist.
L09 §5.1 has the rules.

**Every other cap stays.** An automation, a guest, a phone, a missing sandbox, a CLI whose weaknesses
nobody accepted and a database that somebody changed lower the mode as before.

**The latest choice wins.** The row remembers the mode that the agent had. If the person lowers the
agent afterwards, the row ends. Somebody who makes an agent careful wants it careful everywhere.

**Only this computer raises.** A phone can lower a mode and never raise it (L09 §3.2), and the row
follows that rule. A locked vault can sign nothing, so the menu says that it is locked instead of
showing a mode that does not hold.

**The mode shown is the mode in force.** The composer shows the mode of the chat, or else of the agent,
and when a cap lowers it, one line says which one.

**It holds at once.** A person who waits for a run and raises the mode does it because of the card
in front of them. So a higher mode counts from the next call of that run, as a lower one always did. It
does not for work that nobody watches: that keeps the mode that it was started with.

## Consequences

- A table, `chat_mode_grants`, among the covered rows. Integrity checks, the move to another computer
  and a reset of the vault treat it like a rule.
- A chat whose mode was set above its agent's before this version has no row, so it stays as careful as
  it really was. The line under the menu says so, and choosing the mode again is enough.
- A worker that the agent starts in such a chat has the mode of the chat when it is the same agent.
  Another agent keeps its own mode, and the mode of the caller is still its ceiling.
- A person can now give Full access to one chat of an agent that asks everywhere else. That is the
  narrower way, and the menu is where they look for it.
