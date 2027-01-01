# 0103. Share guarded connection authority for one Core boot

## Context

The launcher needs credentials to dial a server. Authorization in turn needs
the reviewed launcher configuration. Integration-managed servers belong to an
account and cannot accept a second grant through server sign-in.

## Decision

Build the authorization manager with a lazy lookup of the launcher. Check
server ownership before lookup and issuer confirmation. Resolve account drafts
against the bundled catalogue. Share a guarded transport with other connection
consumers. In test builds default to denial and accept explicit in-process
fixtures only.

## Consequences

Shutdown must release flows before transport teardown. A fixture owns its
injected transport across simulated restarts. Renderer requests cannot select
network implementations, OAuth listeners or client metadata documents.

## Alternatives considered

Copying URLs into the manager would permit stale consent. Separate network
clients would duplicate destination checks and test isolation.
