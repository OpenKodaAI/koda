# 0100. Bind a connected web search to the reviewed destination of one model step

## Context

A native search happens while the provider streams. A connected search sends a
query to another account after the model finishes. An approval or reconnect
can change the available destinations between those events.

## Decision

Prefer the admitted native declaration. Otherwise authorize the web search
alias and select exactly one compatible, reviewed, read-only MCP definition for
the run. Offer an ordinary client tool with the supported query fields. Pin the
model step, account, server, configuration, classes and definition. Evaluate
the concrete tool with the exact outgoing arguments in the usual call pipeline.
Resolve the same destination again before dispatch. An expired binding requires
a fresh model step. Commit the validated URL list with the untrusted result.

## Consequences

The model cannot select an account or tool by injecting arguments. A changed
route, ambiguous inventory or missing grant cannot redirect the query. Search
results follow the same model and session restrictions as native evidence.
Only the provider's server execution reports native request fees. A connected
service with no reported price has unknown cost.

## Alternatives considered

A search for substrings in tool descriptions can match private account or
document searches. Calling the internal indexing port would bypass the
agent's policy. Choosing the first account would make routing depend on list
order.
