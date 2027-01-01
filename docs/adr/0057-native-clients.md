# 0057. Use typed native connectors with guarded I/O

## Context

Forge clients need account isolation, including self-hosted instances and CLI
credentials. The Postgres integration needs structured classification of one
statement, a read-only transaction and a bounded result. The workspace supports
Node 22, so every runtime dependency needs a compatible engine declaration.

## Decision

Use `octokit` for the GitHub REST and GraphQL APIs and `@gitbeaker/rest` for GitLab.
Pin the latter to 43.8.0, whose declared runtime includes Node 22. Bind each
client to one authorized account and origin. Network adapters receive a controlled
requester. Do not let a vendor client own redirect, retry or credential policy.

Pin the PostgreSQL parser in `libpg-query` and validate the syntax tree before
opening a request. Use `pg` and `pg-cursor` for the extended protocol and bounded
fetching. The database adapter owns verified TLS, the approved destination, query
limits, cancellation and read-only transaction settings. The model sees tool
inputs and validated summaries, never the connection string or raw driver error.

## Consequences

Release verification must load the WebAssembly parser from the packaged app and
exercise both native clients through the guarded requester. Unavailable capabilities
produce typed errors. Credentials remain in the Core. Version pins need explicit
compatibility and fixture checks at each upgrade.

## Alternatives considered

A raw HTTP implementation duplicates vendor clients that L20 will share. SQL
keyword matching misses modifying common table expressions. A transaction alone
does not reject a modifying request before dispatch. Fetching an unbounded result
before summarizing it defeats the process memory bound.
