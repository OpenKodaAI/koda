# 0165. Bind a one-shot role to its selected login

Accepted · [Model roles](../spec/logic/L04-providers-models.md#58-modeldefaults) · [One-shot calls](../spec/logic/L05-agent-runtimes.md#513-one-shot-role-calls)

## Context

An agent may use a CLI login on a connection whose default credential
charges an API key for the same model. A title or summary also has a
different lifetime and permission set from the conversation it describes.
Reusing a conversation's process can transfer tool authority or history.

## Decision

Resolve each job against the original model and the selected credential.
For CLI calls, carry the verified login, installation and revision through
preparation. Composition gives the existing adapter a single-use start,
a private local workspace and a fresh cancellation signal. Recheck that
binding and the model and budget decisions at each dispatch. Close the
scratch directories and the redaction scope when the job ends.

The adapter returns the turn's usage. Composition records it once with
the originating purpose. Native requests continue through provider-net,
which owns the corresponding ledger write.

For memory consolidation, retry only failed groups at the next window.
Keep their local sequence numbers, last update times and revision counters
in the existing metadata store. Resolve authorization again each time.

## Consequences

An unavailable login or revoked decision can cause the calling feature
to use its degraded behavior. A later job resolves from scratch. Sharing
a model name cannot silently move a request to billed transport.

If one merge reduces a 50-entry window to 49 entries, its failed neighbor
can still run. A changed entry invalidates the original group. New entries
keep counting toward a later window.

## Alternatives considered

Reading just the profile runtime loses the agent's pin. Retrying with the
default credential can cross a billing boundary. Implementing separate
CLI commands for role jobs would duplicate the adapters' protocol and
process controls.

Advancing the retry threshold like a fresh run would skip newly eligible
memories. Replaying all groups would charge successful calls twice.
