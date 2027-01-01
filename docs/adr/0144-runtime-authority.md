# 0144. Derive CLI permissions from the execution target

Accepted · [Runtime enforcement](../spec/logic/L05-agent-runtimes.md#59-enforcement-matrix) · [Guardrails](../spec/logic/L09-guardrails.md)

## Context

Two sessions of the same runtime can have different login directories,
bridges, host sandboxes and effective modes. A displayed limitation can
remain true after the owner acknowledges it. An external instruction also
has a different source of authority from an attended desktop action.

## Decision

Compute the current, full-access and external columns from the same resolved
facts. Keep acknowledgements scoped to one runtime, target and version. Use
the existing covered-row reader at every decision and its write protocol
for the grant and any matching sandbox acknowledgement together. Preserve
the target's independent switch for allowing unsandboxed execution.

Keep local sockets and the helper proof protocol in the network module.
The protocol carries bounded application messages and has no knowledge of
agent permissions. The runtime binds each process to an active turn and
answers requests through guardrails and the existing tool pipeline.
Use one request per proved connection so concurrent calls cannot share
sequence state or credentials across turns.

## Consequences

A change in mediation can require another decision even within one version.
A locked vault can narrow permissions immediately. Composition must resolve
fresh facts before dispatch and enforce a mode change on a running process.
The external-run owner remains responsible for the separate agent permission.

## Alternatives considered

A single flag on the agent would transfer consent between hosts. Trusting
the session's stored mode or MAC text would miss revocation, replay and
policy changes. Recomputing the columns in each adapter would allow the
dialog and actual dispatch to disagree.
