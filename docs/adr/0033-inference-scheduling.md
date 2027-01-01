# Scheduling inference and page recognition

## Context

A single library call for 64 passages can occupy an entire interactive recall budget.
Page recognition has a separate timeout and a failed instance must be terminated.

## Decision

Use a lazy, independent instance of the same worker entry for recognition. Serialize
passage slices on one model instance with an interactive priority queue. Cap slices
by the number of padded characters and passages, allowing a single long passage.
Validate response cardinality per slice. Return the full ordered result or fail the
request. Discard each failed worker and its reply channel independently.

## Consequences

Model weights stay shared across passage and query inference. Interactive requests
can run between slices. Large inputs may require more calls. The probe measures
this throughput trade-off and process RSS, including worker threads.

## Alternatives considered

A second loaded copy for queries would increase memory pressure. Timeouts alone
would discard useful work. A shared queue with no yield points leaves a long
passage batch ahead of every waiting query.
