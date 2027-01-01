# 0159. Validate runtime access against channel membership

Accepted · L05 AC 23 · L06 §2.1 · L19 §2.1

## Context

Two members in one session can use distinct runtimes. A lead-only check excludes the
second member. Accepting any agent identifier could let another agent use this history.

## Decision

Introduce the L19 membership table at M6. Record only existing channel leads in the
upgrade, with the system as the principal performing the import. Require membership
and a matching role for each runtime participant in a channel. The active conversation
still determines the lead of a direct message or single-agent session.

Apply this check to runtime file leases as well (R3922). Bind each reader,
watcher and turn to the session and agent. Recheck the member's signed scope
on each use. Carry the reader's agent through skill warnings and external
edits so the affected checkout can be found without guessing the lead.

## Consequences

The channel router can adopt this table in M7. Existing direct messages need no
rewrite. Removing an agent or channel clears its membership by foreign key.
Session-only policy queries still describe the lead. Skills sharing a physical
directory keep one checkout lock and reference count. Editing that checkout
taints the sessions using it. Releasing one reader leaves other readers intact.

## Alternatives considered

A previous run is historical evidence. It can outlive membership. A separate runtime
roster would require synchronizing two sources of membership authority.
A session-only file reservation blocks a second runtime or routes its warning
to the wrong reader. A lock per agent alone cannot protect a shared directory.
