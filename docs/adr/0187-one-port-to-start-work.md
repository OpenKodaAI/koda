# 0187. Start every run through one checked port

## Context

Until M6 a run came from a person, a retry or a project request. M7 adds
tasks, automations, bridges, channels and workers. Each of them must state who
the run answers for: its principal, whether someone watches, who wrote the
instruction, the taint it starts with, the limit on its permission mode and
its depth in a chain. A missing value would widen the authority of a run
without an error.

## Decision

Create every run through `WorkRuns.start` in the caller's transaction. The
input names every provenance field, and a caller without a value passes null.
Decide everything that can refuse the run before the first write. Return
`queued`, `duplicate` or `refused` with a code. Store the mode limit and its
origin, the lender of the agent slot, the start key and the ledger purpose on
the run. A retry copies the limits of the run it repeats.

## Consequences

The compiler finds a caller that forgets a field. The run and the row that
asked for it commit together. A repeated start with the same key returns the
first run, also after a restart. The scheduler and the guardrails read stored
facts and need no lookup in another module. A new source of runs must extend
the input, and every caller then states the new field.

## Alternatives considered

Optional fields with defaults hide a forgotten value. A start after the
caller's commit can lose the run in a crash. A savepoint around a late refusal
rolls the rows back but still announces them, because the announcements are
already queued.
