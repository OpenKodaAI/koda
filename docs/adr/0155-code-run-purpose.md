# 0155. Preserve the purpose of an ephemeral code run

Accepted · L06 §2.3 · L20 §§5.9, 5.11 · L21 §5.1

## Context

A user can request both an ordinary chat and a pull request review. Both have the same
trigger. A worker can resume the run after the original caller has gone away.

## Decision

Persist the two specialized code purposes on the run. Require plan mode for either.
The internal dispatcher records the purpose in the transaction that queues the run.
Every model attempt reads the saved value. Old rows and ordinary sessions omit it.

## Consequences

Upgrades preserve existing classifications. The ledger can distinguish a review from
a failure explanation, including on a repeated model attempt. A specialized run cannot
be elevated to a more permissive mode.

## Alternatives considered

Inferring purpose from the prompt would let quoted text affect billing. A transient
map would lose classification across recovery. Adding trigger values would conflate
the person initiating the work with the reason a model call was made.
