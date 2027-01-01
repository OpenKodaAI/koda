# 0061. Keep credentialed requests separate from public document fetches

## Context

The existing guarded web client performs anonymous GETs and may follow redirects.
MCP and native accounts send credentials, form bodies and streaming protocol requests.

## Decision

Reuse the physical pinned hop and bounded response stream. Select methods, headers,
approved origins, byte and time limits in a separate Core-only adapter. Check all
addresses on every send. A preflight classifies a possible approval without making
a request. It never substitutes for the check immediately before connecting.

## Consequences

A caller can explicitly handle a runtime mirror with another checked GET.
Credentialed requests never replay automatically. The generic web client keeps
its anonymous interface and existing loopback restrictions.

## Alternatives considered

Using the SDK's default fetch would bypass DNS pinning. Extending every web
consumer with arbitrary headers would unnecessarily widen tool authority.
