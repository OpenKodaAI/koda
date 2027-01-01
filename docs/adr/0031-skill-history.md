# 0031. Durable skill review and replay

## Context

A run may end while an edit is awaiting review. A template may outlive its source agent.
Materialized directories may have changed on disk before a crash. Version history has a
retention limit, independent of the lifetime of each of these records.

## Decision

Add a nullable provenance object to template skill snapshots. Treat older snapshots as
untrusted. Keep a write receipt per run and call with its input digest, request time and
result. Store no credential, script content or unredacted tool parameters in the receipt.
Count recent receipts by agent. Record externally changed directories with the physical
runtime root, skill, path, observed hash, version and time. Recheck the path and contents
before adoption. Exclude local directory associations when restoring on another device.

## Consequences

A previous version may be pruned without reopening a write budget. A repeated call cannot
replay a different input as a new edit. Two runtimes using the same working tree can hold
separate materializations. The new schema is additive and no application code infers trust
from an absent provenance value.

## Alternatives considered

Counting version rows loses pending changes and allows deletions to reset the limit.
Relying on an in-memory list of dirty directories loses the review record after restart.
Extending the materialization primary key would require rebuilding a live table. Its
physical root already distinguishes runtime directories.
