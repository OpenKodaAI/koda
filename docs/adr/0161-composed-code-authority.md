# 0161. Compose code operations around the signed checkout

## Context

Worktree discovery, session admission, Git operations, forge calls and interactive
terminals can all reach the same repository. A folder a user selected once can be
moved or replaced. A connected account can be revoked while a review is open.
Starting background work in a constructor would also run it in recovery mode.

## Decision

Core owns one project registry. Wire Git session checkpoints and tool scopes to
the same project access object used for conversations and terminal targets.
Resolve the forge from that project, then authorize the specific account, origin
and repository before a request. Keep only the enabled, reviewed local projects
in MCP discovery. Use the existing late references while the service graph is
being built. Call startup methods only from normal boot. Close monitors, polling
and PTYs before draining the connection manager.

## Consequences

A stale project review, expired account or missing checkout can fail an operation
even if its card remains visible in the renderer. Project data and credentials
stay in Core. Visibility and process observations drive the status service.
A failed boot can close resources that have never started.

## Alternatives considered

Passing renderer paths and account choices directly to each client would require
repeating trust decisions and would allow inconsistent lifetimes. Eagerly creating
independent registries would duplicate watchers and split writer coordination.
