# 0060. Authorize the supervised session from the private server record

## Context

A caller can hold a stale hash, an old draft or a preview from a stopped peer.
A renderer cannot safely retain credentials or decide whether a command has
changed. The protocol client must share the same supervised child as the call.

## Decision

Derive launch identity inside the Core from validated persisted columns and
pin metadata. Store references and preserve the positions of absent credentials.
Bind submitted forms in the same transaction as the server. Check the binary
and argv files at startup. Share one connection attempt among concurrent
consumers and retire it on explicit invalidation or idle expiry. Delegate
protocol initialization and draft tool discovery through the negotiated peer.

## Consequences

A preview can inspect a consented disabled server, while regular use requires
enablement. Secret rotation closes the session and invalidates preview state.
Command changes require consent. The launcher owns cleanup on every exit path.

## Alternatives considered

Accepting a client hash without reconstruction would allow a stale approval to
outlive an edit. Launching from the protocol client would lose process ownership
and could mix the Core's environment into the server.
