# 0177. Check CLI authority again on the receiving host

Accepted · [L05 §5.14.3](../spec/logic/L05-agent-runtimes.md#5143-remote-core-drive) · [L24b §5.15](../spec/logic/L24b-remote-hosts-ssh.md#515-run-bundle-phase-2)

## Context

The desktop owns the user's acknowledgement. Its last probe can describe a
different guarantee from the one available when the host starts a turn.
Each Core protects its own login records. A desktop grant for local execution
cannot authorize the same CLI on another machine.

## Decision

The desktop resolves the pinned installation and host login at dispatch.
It includes the exact acknowledged letters only when the signed grant covers
that target and the effective mode is full access. The authenticated link
binds the runtime member to its original run, session, agent, host and pin.
Each peer checks its own current installation revision and the directory
belonging to that credential. A system login has no configuration directory.

The receiving Core computes its own matrix. When the grant fails to cover it,
the Core chooses the highest available mode within the cap and appends the
limitation keys to the host session log in the acceptance transaction.
The run owner records the effective mode in the same transaction. A failed
admission commits neither change. The desktop consumes the event through
its mirror.

## Consequences

A changed identity requires a new selection. A change in guarantee can narrow
the mode without losing the turn. The controlled M6 link exercises the policy
and log boundary. M10 owns authentication, start deduplication, process
lifecycle, revocation delivery and mirror synchronization.

## Update at M10 (R5105)

The runtime member became `logins`, one entry for each login that the chain of a run uses. The
connection proves who the desktop is, so the host does not repeat the check of the person's decision.
It checks its program, its folder and its own matrix column. The rows that it writes name the target
`local`, because that host is the computer of its own Core. The cap event also carries the new mode.

## Alternatives considered

Copying a login or its environment would transfer credentials. Reconstructing
the accepted letters from the latest probe loses earlier coverage. Trusting a
grant id or substituting a host-local acknowledgement would let a different
run use authority the desktop never dispatched.
