# 0073. Bind native requests to the current account

## Context

The same catalogue entry can offer both REST and MCP. CLI credentials change
without notice and account hosts can differ on a single installation.

## Decision

Construct an operation-scoped client using Core's selected account, original
catalogue method index and reviewed origin. Use the pinned forge clients to
build requests with a guarded transport. The transport receives a single
allowed origin per request. Reject redirects, cap response bytes and translate
errors without forwarding URLs, bodies or SDK messages. Resolve the CLI token
only after host validation.

## Consequences

No client owns durable credentials or hidden pagination. The caller verifies
access, registration and identity continuity, supplies a fresh credential for
each operation and owns revocation notices and activity records.

## Alternatives considered

A shared mutable client can mix accounts during concurrent calls. A client
cached per account needs invalidation on credential rotation and CLI logout.
A global fetch override also affects unrelated providers.
