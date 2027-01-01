# ADR 0028 — Context indexes and durable ownership

## Context

Retrieval needs stable document identifiers across vacuum, backup and replay. A knowledge
item belongs to one agent, and a compaction boundary only has meaning within its original
session. A skill has a single active revision but a library search must tolerate renames,
version changes and soft deletion. Users can decline the local index download.

## Decision

Use explicit integer primary keys for memory and knowledge text, with external-content
FTS5 tables maintained by triggers. Bind a chunk to both its document and agent through
matching composite keys. A prune references its own session and compaction together.
For skills the searchable fields span two tables. Maintain a small FTS projection of the
current active version, keyed by an unindexed skill ID. Include the text indexes in the
ordinary forward-only migrations. Vector tables have a separate per-space lifecycle.
An absent extension or model cannot prevent these migrations from running.

## Consequences

The writer pays for index maintenance and the two composite indexes. Search reflects the
same commit that deletes or changes the owner. Skill history stays immutable and can be
published by moving the current-version pointer. Existing agents acquire a usage row on
upgrade. A null recount timestamp means its totals have not been measured.

## Alternatives considered

Independent item and agent foreign keys would accept a chunk assigned to another agent.
An implicit rowid could change during vacuum. A startup-only index rebuild would leave
deleted text visible until the next boot. Requiring a native vector extension in SQL
would prevent a text-only restore on an unsupported platform.
