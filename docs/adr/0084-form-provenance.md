# 0084. Keep UI form provenance until consumption

## Context

A secure form can outlive its dialog. Transient credentials from different flows may
share a field layout. Checking only its shape leaves the intended client and owner
unknown when an operation probes or consumes the form.

## Decision

Store the trusted RPC client id on UI forms together with the target kind and optional
target id. Require the same client for submission, cancellation and consumer operations.
Check purpose-specific rules in each owner. Validate a provider probe against the
bound connection's effective origin. Agent forms retain their conversation checks.

## Consequences

Old unclaimed UI forms cannot be reused after upgrade. They expire normally.
No secret value enters these fields or any response. A form with no target id remains
usable for creating a new object in its declared component.

## Alternatives considered

A per-process map loses its binding after restart. A purpose label alone cannot identify
a connection. Propagating decrypted inputs through clients would bypass the vault.
