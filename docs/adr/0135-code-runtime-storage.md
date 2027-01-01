# 0135. Preserve project history and renew execution authority

Accepted · [L02 §5](../spec/logic/L02-storage.md) · [L05 §2](../spec/logic/L05-agent-runtimes.md) · [L20 §2](../spec/logic/L20-code.md)

## Context

A project, its checkout and the conversation attached to it can have different
lifetimes. An imported workspace may name a real folder, a CLI login, a live
terminal, or a database endpoint on the receiving machine. Reusing that state
could launch an unreviewed command or send credentials with weaker TLS.

## Decision

Apply fourteen forward migrations after the M5 head. Keep each change with its owner.
The first eight cover the original project and runtime data. The next two add
the signed Git review baseline and the [purpose of a code run](0155-code-run-purpose.md).
The last four cover [skill ownership](0158-cli-skill-proof-storage.md),
[channel membership](0159-channel-runtime-membership.md),
[attachment copies](0160-local-runtime-file-receipts.md) and
[native results](0166-native-tool-files.md). The [migration inventory](../spec/logic/L02-storage.md#54-migrations)
lists their order.

The seventh preserves both checkpoint refs and the user's per-checkout
cleanup choice. An event alone may be pruned. Record when automatic cleanup
resumes so a stale notification cannot cause immediate deletion.
Store one primary worktree per repository and at most one default Git identity.
Reference the checkout from a conversation and clear the reference on deletion.
Keep pull authorship separate from the evictable forge cache. Use the existing
checkpoint rows, including their two object lengths. Task and host references
acquire their foreign keys when the owning tables land.

Store CLI state by session and agent. Enforce one system login per runtime
and machine. Use null for existing local logins. Add the host foreign key
when the host table exists. Store a separate signed digest for reviewed
execution choices so credential rotation and launch consent can be
revoked independently. Losing a credential invalidates the external thread atomically, even
on a cascading delete. A replacement database loses executable approvals,
live handles and the bindings to the original machine's CLI directories.
Backups and exports omit install projections. On replacement clear launch
grants and account labels before the operator can sign in again.

Use the existing signed grant protocol for full-access acknowledgements and
PostgreSQL transport decisions. Bind each database decision to the account,
credential reference, canonical destination, TLS mode, risk acceptance and
timeout. Keep observed role capability nullable and informational. Seal the
registered tables present at the validated source schema before a replacement
is published, including when the source predates new grant tables.

For Git configuration reviews, sign an optional array of redacted labels
and SHA-256 digests alongside the existing aggregate hash (R2379).
An absent array preserves the original grant format. Never derive a new
baseline from a changed checkout until its owner confirms the review.

## Consequences

A disconnected account can be identified and reconnected. Fresh consent is
required before using its privileges. Restoring an isolated login requires
a local binding. Conflicting system logins abort their migration without
selecting or deleting an identity. A removed tree leaves its conversation
readable. Sign-in terminals cannot persist a scrollback blob.

## Alternatives considered

The aggregate digest alone cannot identify removed keys. Storing original
values would persist sensitive configuration.

Cascading checkout deletion into sessions destroys history. Trusting flags
or configuration paths on import would transfer authority across machines.
One nullable job key would admit duplicate pipeline-wide explanations in
SQLite. A partial unique index covers that case.
