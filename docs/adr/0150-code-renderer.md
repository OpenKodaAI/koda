# 0150. Read project and forge state from the shared Core cache

## Context

The Code views previously changed separate copies of project, review and profile state.
A write to a forge can be delayed or rejected, an external comment id can equal an
unrelated entity id, and project writes return a summary without the trust preview.

## Decision

Use the renderer's existing typed data layer for project views and mutations. Join project
sessions by the conversation's worktree, preserving the distinction between conversation
and session ids. Translate web aliases at the services boundary. Keep drafts, focus and
layout local. Refresh affected views on confirmed writes and invalidate in-flight reads
on a feed change. Keep account ids canonical for selection and profile writes.

## Consequences

A successful assignment and Undo each require a validated Core action. Failed actions
leave the last observed state visible. A project summary cannot substitute for a local
trust review, and a Code write cannot update unrelated entities by raw vendor id.
Requerying adds a round trip and lets all open views converge on the same account,
checkout and review state.

## Alternatives considered

Mirroring the query data into independent stores requires duplicate reconciliation after
every reconnect. Adapting the original all-in-one fixtures would force each list to
load every diff and comment. Both approaches lose the distinction between a missing
measurement and a measured zero.
