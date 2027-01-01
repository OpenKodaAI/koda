# 0149. Bind agent Git decisions to the active checkout

Accepted · [L08 §§5.10, 5.12](../spec/logic/L08-tools.md) · [L09 §5.2](../spec/logic/L09-guardrails.md) · [L20 §5.6](../spec/logic/L20-code.md)

## Context

The same arguments can mean different writes after an approval or a restart.
A switch can change which branch receives a commit. A fetch can move a
remote-tracking ref. An alternate push URL can point to a different repository.
The user must see the effect that the executor will attempt.

## Decision

Code resolves the active session and prepares a bounded operation through
the hardened Git runner. Tools receives its display target, absolute paths,
destination, risk facts, a digest and a callable operation. The digest covers
the signed checkout, actual operands, relevant file and ref state, active
programs and selected identity. Only that digest crosses the replay boundary.
Execution re-evaluates the operation and its authority under the checkout's
index lock. The engine already holds the writer reservation.

A selected commit uses [Git's explicit path mode](https://git-scm.com/docs/git-commit)
to exclude unrelated index changes. A force push uses an
[explicit expected object](https://git-scm.com/docs/git-push) for the named
destination. Reconciliation of an uncertain push inspects
[the remote ref](https://git-scm.com/docs/git-ls-remote) at the actual push
URL. Only an exact full ref and object id confirm completion.

## Consequences

A changed input or grant requires a fresh decision. A missing protection
answer requires publish authority. Approving a destination cannot grant
access to another host or silently move the lease. Failed commits can leave
selected paths staged. A lost push response requires a user decision before
a second attempt. A confirmed remote result needs no additional push.

## Alternatives considered

Routing agent actions into the interactive panel would re-enter the writer
reservation and would give agents the panel's principal. Reconstructing a
command from its display string would drop path boundaries, identity and
ref state. A separate approval store would duplicate the tool pipeline's
durable decisions and recovery protocol.
