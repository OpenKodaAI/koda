# ADR 0012 — Persist model-facing results per tool call

Date: 2026-12-15 · Status: accepted

## Context

One model step can emit several calls. An earlier tool may finish and change a file before a
later call blocks on approval or throws. Saving history only after the entire step returned left
a completed call with a short preview in the next model request.

## Decision

The tools pipeline passes each finished result to the context store through the session log port.
Both writes use the call's existing transaction. This applies to live calls, resumed approvals and
explicit replays. If writing the history copy fails while the transaction remains active, commit
the call and retry the copy after commit. If that write rolls back the whole transaction after
execution, persist just the terminal call, taint and event in a fresh transaction. Retry the
history copy separately after that commit so even a short result without a blob can be kept
when the fault clears.

History reads the saved text first. When it is missing, the assembler can await the tools module
to read the redacted blob and apply its result budget and untrusted wrapper. The assembler tries
to store the reconstructed text. When only a preview survives, it carries the explicit preview
marker. Reconstructed envelopes have a stable identifier derived from the step.

## Consequences

No executor runs to repair history. A later failure cannot erase an earlier call's result.
Reconstruction can differ from the original envelope or budget when the exact copy was lost.
The step still owns its history row by foreign key. No migration or event payload change is needed.

## Alternatives considered

- Saving the result only after the terminal transaction leaves a crash window for every call.
- Duplicating tool output in session events would expose it to additional readers and retention
  policies.
- Replaying the original tool could repeat a file write or a remote side effect.
