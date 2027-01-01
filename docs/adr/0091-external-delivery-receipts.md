# 0091. Separate delivery receipts from group context

## Context

Repeated delivery must not create another external turn. A message received for
context can belong to a participant with no permission to start a run.

## Decision

Keep a receipt per external thread and delivery id in the run transaction. Store
only the ids and instruction source. Bind its lifetime to the conversation.
Keep short-lived group context in the account-owned buffer defined by L18.

## Consequences

Replaying an accepted delivery returns the original ids. Deleting an account
clears its context. The source adapter must enforce the shorter retention
and distinguish context, drop and delivery decisions.

## Alternatives considered

The conversation key alone cannot identify duplicate messages. Repurposing
the group buffer would confuse unpaired messages with delivered turns and
would lose receipts when entries expire.
