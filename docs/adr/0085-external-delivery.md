# ADR 0085 — Bind each inbound instruction to a verified sender

## Context

The desktop send command resolves directives, can steer a running turn and can address other
agents. A bridge supplies untrusted text. Pairings and agent access can change between deliveries.

## Decision

Keep delivery on an internal engine port. Validate the envelope, then resolve the current
binding synchronously in the same SQLite transaction as the conversation, message, run and
receipt. Require a connected account linked to the resolved agent for account deliveries.
Only the authority can attest pairing, ownership and audience eligibility. A refused or
missing binding grants nothing. Recheck the binding on duplicate delivery. Refuse a change
in ownership or agent for a previously used thread. Check the thread again at enqueue,
including for retries and ordinary sends. Keep bridge DMs hidden from the desktop DM lookup.

Group updates are bounded per chat. Copy only preceding visible group updates to a pending
run's in-memory trigger payload. Drop pending copies on account removal or terminal state.
The assembler counts the wrapped window in the current request and excludes it from the
frozen document replayed on subsequent turns. A restart omits the optional copy, so late messages cannot change what that run receives.

## Consequences

No public send field can select an external identity. An ownership transition needs explicit
session retirement. Message deduplication lasts through restarts for the life of the conversation.
The bridge producer remains responsible for vendor identity verification, pairing and drop counts.

## Alternatives considered

Reusing the owner's DM would share history. Reconstructing pending group context at dispatch
would expose later updates. Persisting group history as user turns would allow bystanders to
start work and retain their input beyond the buffer window.
