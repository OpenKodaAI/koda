# 0118. Persist closure separately from the answer to an MCP question

## Context

A form can be cancelled or outlive its server. On recovery, the audit record,
the question in the conversation and a device's pinned request can disagree.
A device clock may lag behind the Core, and being past the local deadline says
nothing about whether someone submitted a response.

## Decision

For unanswered MCP forms and URL decisions, record `closedReason` with the
value `expired` or `cancelled` in the existing message block. Preserve the
deadline and update the block for the same request, session and run. Treat
the server's pending record as the authority for accepting a response. Do
not store entered values or manufacture a completed answer.

## Consequences

Earlier blocks without this optional field remain readable. The transcript
shows a localized state, while the pending row omits the closed question.
A URL choice waiting to be sent is discarded. A stale client still has to
pass the normal check before the Core can accept a reply. The existing block
payload supports this addition without a database migration.

## Alternatives considered

Inferring closure from a client timer would make the outcome depend on clock
skew. Marking an expired form submitted or attaching a fictitious option to
a decision would report a choice the user never made. A separate request list
would introduce another source of truth during reconnect.
