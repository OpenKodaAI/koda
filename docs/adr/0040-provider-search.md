# ADR 0040 — Bind provider search evidence to its originating model step

## Context

A server tool executes inside the provider's response. The Core cannot intercept the
provider's internal network requests or ask a person to approve a query before the provider
generates it. A generic tool call would execute the search again. The
[provider's protocol](https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool)
also requires encrypted result data for native continuation and reports request fees
separately from token counts.

## Decision

Enable the basic server tool on verified direct profiles only. Check policy with the active
run and effective classes before offering it. Withhold it on any decision requiring approval.
Pair the raw server frames with the SDK's validated call, actual query and result. Check the
decision again on receipt. Feed the public projection through the existing tool pipeline
and settle URL provenance and taint with the result before streaming subsequent answer text.
Share the model step's call ceiling with ordinary tools and use the provider's measured
search count in that attempt's ledger row.

## Consequences

Citations for validated, displayable result URLs survive in the answer. Later calls to
the same model may receive already enveloped evidence from the session. Koda discards the
encrypted continuation payload and never forwards a search action or its result to a
different model. A new search requires a fresh declaration and a new policy check. Koda's
own URL fetches remain subject to the network guard.

## Alternatives considered

Keeping the complete provider transcript would permit native continuation but retain opaque
provider data across turns. Running a local tool from the reported query would duplicate work
and could charge twice. Offering the server tool before policy review would allow an action
to occur before the Core could withhold it.
