# 0056. Keep MCP transport ownership in the Core

## Context

A server must not start before consent. The Core owns its process group, exact
environment, sandbox, cancellation and logs. It also owns address validation,
origin-bound credentials and all network connections. The MCP SDK can perform
version discovery and request correlation, but its default stdio client starts
processes itself and merges environment values. See [the local transport and
package probes](../research/spikes/S3-mcp.md).

## Decision

Pin `@modelcontextprotocol/client` and its core at 2.5.0. Use its protocol types,
negotiation and message codecs with a transport over supervised pipes. Bound each
line before decoding. For Streamable HTTP inject the guarded web adapter on every
request, including discovery and cleanup. Keep the SDK Node server adapter and
server in development dependencies for loopback tests only. Pin the Apps schemas
at 2.0.4. Treat valid protocol messages as untrusted until the frame identity,
capabilities and user authorization have been checked.

Use the public suffix list in `tldts` for site comparisons, including private
suffixes, and exact origins for credential destinations. Parse local TOML with
`smol-toml`. Inspect tar.gz entries using `tar` and reuse the existing bounded
ZIP directory reader on Windows. No system package manager is part of extraction.

## Consequences

The manager must cancel calls, close streams, supervise exits and restart only
according to the application policy. Probe retries cannot silently launch a
second process. Public metadata and captured responses remain separate from
authenticated smoke tests. Keep wire protocol upgrades and the review of the
application's authorization rules explicit.

## Alternatives considered

The stock stdio transport bypasses the application process registry. Standalone
JSON-RPC would duplicate SDK validation, multiplexing and cancellation. A generic
HTTP transport would lose destination and redirect controls. A second ZIP reader
would duplicate the storage module's bounded parsing.
