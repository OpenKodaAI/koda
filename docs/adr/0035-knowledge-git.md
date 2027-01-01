# ADR 0035 — Isolate repository reads for knowledge ingestion

## Context

An L13 knowledge grant covers committed files. Its Git directory can contain nested
configuration, executable hooks, alternate object stores, rewrite rules and references to other
directories. Sync also reads from an evictable cache, so even previously published metadata can
change between reads. A local read has no reason to contact a server.

## Decision

Use the L08 workspace process boundary and the L20 minimum Git version. Run Git from a private
home with a new bare repository. For a local grant, resolve loose and packed references under the
grant and copy verified loose objects and packs. For a remote, start from a shallow, filtered
HTTPS transfer with an authorized address pinned to the exact authority. Supply an account
helper only through a matching short-lived authorization. Keep network access disabled for Git
plumbing and reject redirects. No source configuration, object alternates, hooks, worktree files
or cached program keys enter the new repository.

Read regular blobs in bounded binary batches, checking the framing and the object hash. Reconcile
each selected tree with the previous one when available. Reserve temporary bytes against both
quotas and protect active paths from eviction. Publish the remote cache only after the reader
finishes and discard staging on cancellation.

## Consequences

The reader can reject a repository with external metadata, linked object files, unsupported
reference storage or insufficient room for a private snapshot. The snapshot costs temporary
disk space proportional to the copied objects. A missing earlier revision falls back to a full
selection. A local read cannot run a repository's filter or refresh a missing object from the
network. L20 operations that modify a real worktree still need the complete program-key
enumeration and trust checks in L08 §5.12.

## Alternatives considered

- Running Git in the picked directory would require opening includes and alternate stores across
  a user grant while preserving the same isolation under concurrent changes.
- Checking out files would invoke extra conversion machinery, use more space and introduce
  platform-specific path and symlink semantics.
- Reading arbitrary packed objects in the Core would introduce another Git implementation to
  maintain and secure.
