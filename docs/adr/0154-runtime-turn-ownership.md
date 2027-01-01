# 0154. Bind a CLI process to a session and a turn

Accepted · [Runtimes](../spec/logic/L05-agent-runtimes.md) · [Runs](../spec/logic/L06-sessions-runs.md) · [Context](../spec/logic/L07-context-compaction.md)

## Context

An agent may participate in several conversations. A process can survive its
turn, die while a permission is open, or start an item before requesting
permission. A runtime can also report cumulative counts and confirm compaction
without a token count. A shared process or a guessed count would give the wrong
conversation access to a tool, history, or usage.

## Decision

Keep the driver responsible for run transitions and the runtime adapter
responsible for physical processes. The engine binds a session and agent to one
credential, target and canonical working directory. An active callback must also
match the launch, PID and turn. Recheck authority after asynchronous acquisition
and before sending. End permission grants after draining the turn. Keep the file
lease until both the process and its last scan have ended.

Stage only redacted tool names, digests and call ownership until permission
mediation is known. Recover unfinished calls through the existing tool state
machine. A late answer cannot authorize a second execution by Koda.

Record subscription reports against the model actually reported and advance
cumulative totals in the same transaction as the ledger. Preserve missing usage
and require a measured baseline and result before calculating savings. A
confirmed compaction can still produce a notice without counts.

Use the same handoff operation for an explicit switch and a permitted fallback
between runtimes. Bind the summary blob, inherited taint and new session in one
write after checking that the source is still current. A queued run can keep
its original message across handoffs while every boundary permits that
message. A rewind or a change of conversation ends that link.

## Consequences

An idle process can resume its own thread. A failed resume starts a handoff on
the next turn. A crossing can fail without changing the current model, and
incomplete telemetry can leave a savings figure unavailable.

## Alternatives considered

A process per turn would discard inexpensive reuse and complicate steering.
An agent-wide handle would mix channels. Recording every item as soon as it
arrived would duplicate mediated calls. Treating each cumulative report as
incremental would inflate the cost and budget projection.
