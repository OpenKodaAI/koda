# 0137. Separate project Git execution from private object import

## Context

A project uses its actual working tree, linked worktrees, index and account.
Even a status query can run a configured filesystem monitor. A push can use
a different destination from a fetch, and a Git LFS filter can install hooks
in an empty directory. The knowledge reader already imports objects into a
sterile bare repository. It must never inherit a project's programs or account.

## Decision

Share the fixed Git command controls and credential grant validation. Keep the
private reader's home and repository isolated. For projects, build a command
from a Core invocation, enumerate configuration with scope and origin, and
derive overrides and the trust preview from the same registry. Read configuration
again before using a transfer grant. Bind a credential request to one HTTPS
authority and repository. Refuse ambiguous push destinations before sending
any data. SSH transfers use batch mode and a separate environment.

Trust authorizes reviewed hooks and merge drivers only in a confined process.
Every other invocation disables hooks in the filesystem and configuration.
Keep the checkpoint index path inside the Git environment of the requested
operation. Never include it in the configuration probes.

## Consequences

Configuration reads add subprocesses to each request. Rechecking avoids a
stale decision after an equal-size edit. The checks do not serialize independent
external edits during the Git process. Unsupported transfer configuration fails
closed. Sandbox unavailability blocks an operation requiring repository code.
The public execution port contains no credential material.

## Alternatives considered

An empty writable hooks directory permits filters to reinstall hooks. Overriding
only a few constant names misses custom filter and merge drivers. Running all
Git in the private reader would lose the user's index, configuration and tracked
worktree state. See the [local experiments](../research/git/verification.md).
