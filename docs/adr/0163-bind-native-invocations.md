# 0163. Bind native side effects and answers to a single invocation

## Context

A connector can resolve its account before an approval, a file download
or a request for a deployment value finishes. A form ID supplied in tool
arguments does not prove that the person agreed to this operation.

## Decision

The dispatcher supplies the checked account, operation, arguments and
run to one invocation. Recheck that authority at the point of use. Bind
a Git push to the prepared checkout, destination and full HEAD. Attach
inert bytes to the originating step. For a Vercel value, show the person
the agent, account, team, project, key, target, run and origin on a new
Secure Form. Only the original in-process waiter can take that answer
once. Persist the claim and the outcome without the value or a reference.

## Consequences

A restart loses an outstanding claim. A retry must ask again. A change
to the active account, approval or destination can stop a pending action.
An interrupted write may require reconciliation before another attempt.

## Alternatives considered

Claiming a supplied form or resolving an existing secret would let an
agent substitute an answer sent for another purpose. A general connector
callback detached from the step would also outlive the authority to
perform the action.
