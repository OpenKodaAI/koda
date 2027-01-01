# 0158. Keep the ownership proof with the CLI skill record

Accepted · L02 · L12 §5.6

## Context

Restart loses the in-memory association between a process and its files. A path
and hash in the database do not establish who owns a directory. An old row can
also refer to an object replaced since it was observed.

## Decision

Store a nullable proof beside each materialization and external edit. Update the
record and its signature atomically. Bind the signature to the reviewed root,
directory identity, skill and content. Verify the current object before acting.
An observation alone never gives permission to delete the directory.

## Consequences

Old records stay readable. They have no proof and grant no authority over files.
There is no filesystem walk or signing of old data during migration.

## Alternatives considered

A separate key in kernel metadata could outlive a deleted row. Reconstructing
trust from the path or current digest would authorize unverified bytes on boot.
