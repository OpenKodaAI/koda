# 0185. Share the pipeline attempt identity with the explanation view

## Context

The Core binds saved explanations to the forge scope, pipeline and provider
attempt. A retry can reuse every field the renderer compares. If both
observations show a failed run, a live explanation from the first can
remain visible after the second appears.

## Decision

Include the existing SHA-256 binding as an optional `attemptKey` in pipeline
list and detail output. The view treats it as an opaque equality key and
discards old commands and streams when it changes. The mock uses its own
account and retry counter to provide the same behavior.

## Consequences

Existing records still parse. No table or input changes. A key carries no
authority. The Core continues to check access and ownership itself. Some
providers expose only a modification time or run UUID. An unrelated update
can close the view, and retries indistinguishable to the provider and the
client cannot be separated. Keep the commit, start time and job checks.

## Alternatives considered

Reacting only to a local retry misses changes from another client. Watching
for a queued state misses retries between polls. Sending raw account and
provider identifiers would duplicate the Core's binding logic in the UI.
