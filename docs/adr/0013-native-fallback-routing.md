# ADR 0013 — Route a native chat after a provider failure

Accepted on 2026-12-16. Implements L04 §5.2, §5.6, §5.9 and §5.10.

## Context

A failed attempt can leave a model available through another credential. Switching to a
different connection may disclose a conversation to a new provider or incur a charge.
A user can revoke consent while a request waits. A restart can occur during a hold or
while a rate limit still applies. The next conversation turn should retain the user's choice.

## Decision

The runner owns call attempts and consults the existing model policy and provider selection
ports. It first tries eligible credentials with verified rotation consent. It then considers
the agent fallback and the workspace fallback in order. Each crossing requires verified
consent for that destination. Recheck it at every send, including retries and unattended
runs. A denied hop produces a translated notice. A rejected credential needs a successful
check before it can serve another call.

Change only the active run's model and connection. Use its persisted `model.fallback` events
to exclude models already tried and enforce two hops across pauses and recovery. Recheck
available slots and assemble the next step using the destination's context, budget and
effective effort. Each attempt has its own usage row. The discard boundary in
[ADR 0010](0010-stream-retry-boundary.md) also applies before a switch.

Keep known future reset times in memory and in private `usage_windows` entries keyed by
credential and model. The reserved `retry:<modelId>` entries carry no usage measurements.
Exclude them from provider reports and history. A hold with no known reset can still be
released by a user retry or a successful explicit test of the affected credential.

## Consequences

A new run can use the primary again once its reset time passes. Another authorized credential
can still serve the model during the cooldown. A retry of a held run leaves other runs'
cooldowns in place. Readers of usage windows must preserve the distinction between a routing
deadline and vendor-reported usage.

## Alternatives considered

- Caching consent at dispatch would let an earlier grant outlive revocation.
- Rewriting the conversation or agent would make a temporary switch permanent.
- Keeping deadlines only in memory would lose them on restart. Treating a deadline as
  measured usage would invent quota data. A separate table would duplicate the existing
  credential-scoped storage and expiry fields.
