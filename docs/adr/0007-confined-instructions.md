# ADR 0007 — Review confined instruction changes by content

Accepted on 2026-12-16. Implements R170 and L09 §5.10.

## Context

Normal checkouts and package installations can create instructions or CI workflows at any
depth. The agent must not adopt those files as trusted directions. A command can outlive
its invoking tool, and a crash can occur before its changes are examined.

## Decision

Record each confined command's roots and initial observations before launch. Treat a pending
scan as untrusted. Retain the changed files and associate the observed fingerprints with
one post-command review. Check the reviewed version when a Koda reader resolves the path
or another name for the same file. Keep this state independent of conversation retention.
The ordinary tool decision and the review of resulting files have distinct lifetimes.

## Consequences

The index holds path and identity hashes and content digests. It holds no command text or file
contents. The Core still needs the original roots to recover an interrupted scan. Removing
an approval cannot make a file trusted. Files remain available to their owner outside Koda.
A later write requires a fresh check. The scan adds I/O proportional to the affected roots.

## Alternatives considered

A platform-specific denial prevented legitimate clones. Removing new files on exit lost data.
An in-memory list lost its restrictions on restart. A grant by pathname alone survived changes
to the approved bytes.
