# 0205. Everyone reads the channel

## Context

A person wrote to a channel and one agent answered: the lead. `route()` started a run
for the lead alone when a message named nobody, and the other members were never asked.
They saw the message only if somebody started them later. "How do we stand?" got one
voice, and a question for the designer went to the lead, who answered for them or
handed it on.

Two faults made it look worse. A failed answer paused the queue, so the members behind
it stayed silent although the message was theirs as well. And as long as one member
waited for its turn, the person's own message left the transcript for the list of
queued messages.

Options:

1. **Start every member, and let those it does not concern say nothing.** Each message
   costs a full turn of each member, with its instructions, its tools and its memory. In
   a channel of eight that is eight turns to say "ok", and a model that is asked to
   answer seldom stays silent.
2. **Rules on names and roles.** Free and fast, and wrong as soon as the words differ
   from the role, in every language other than the one of the rules.
3. **The lead decides in its own run.** The lead has a strong model and a long context,
   so the person waits for it to think before anybody else speaks, and it tends to answer
   itself. This is what the channel did.
4. **One short call reads the message for all of them** and says who speaks.

## Decision

Option 4. One call to the model of the role `fast` gets the name, the role and the
description of each member, the last six messages and the new one, and answers with the
tags of those who speak. They then answer one after another in the session of the
channel, as they do after `@everyone`. The others read the message with their next turn.
L19 §5.1.1 has the rules.

**The lead is what remains.** Its run is queued with the message and waits for the
decision. A call that fails, that no model can make or that takes more than 15 seconds,
and a Core that ends meanwhile, all lead to the same place: the lead answers, as before.
So the decision needs no row, no state and no recovery.

**The run is handed over, not replaced.** When somebody else speaks, the waiting run
takes that agent. The run that `sessions.send` returned stays the one that the screen
follows, and its place in the queue stays too.

**A message that is being answered is no queued message.** It stays in the transcript
from the moment the members read it. Who answers next stands under the answer.

**Agents still do not start each other.** Only a message of a person is read this way.
Two agents that find each other's answers interesting would talk until a budget ends.

It can be turned off (`channels.everyoneListens`), and then the lead answers alone.

## Consequences

- Each message to a channel that names nobody costs one more small call (at most 64
  tokens of output). It stands on the ledger as `routing`, on the run that waited.
- The first word comes later by the time of that call. A mention skips it.
- The choice is a model's, so it can be wrong. The person corrects it with a mention.
- On a remote host the lead still answers alone: the host routes its conversations and
  does not know which model of this computer may read them.
- A failed answer does not stop the members behind it from answering the same message.
