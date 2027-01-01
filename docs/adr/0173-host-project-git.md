# 0173. Bind project Git to the execution host

## Context

L20 AC 20 requires status, commit and push through an SSH workspace fixture. The local Git
adapter inspects files directly for trust and LFS. A remote working directory can name an
unrelated file on the desktop. An approved set of hooks can also differ on the two machines.

## Decision

Require an explicit matching host id in the project adapter for the host workspace. Use the
existing command grammar, transport checks and Git hardening for both targets. Compute the
repository ceiling and the LFS configuration file path for the execution platform. The host
workspace supplies the LFS file metadata and the host supplies its own environment.

Keep desktop trust reads, account grants, HTTPS helpers, signing paths, agent approvals and
private checkpoint indices local. The desktop composition binds just its local workspace.
L24b owns the public host binding, host-side decisions, credentials and confinement.

## Consequences

The host fixture can exercise ordinary SSH transfers without any desktop identity. A wrong
target fails before a command starts. Until a host authority exists, operations requiring
one return a typed error. A successful fixture run proves the shared driver and its transport
boundary only.

## Alternatives considered

A local test alias for a remote target would hide accidental disk and environment access.
A second Git driver would duplicate command and transfer policy. Ordinary directory listings
can omit ignored files and cannot replace an exhaustive trust review of the hooks directory.
