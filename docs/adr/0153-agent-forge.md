# 0153. Bind an agent's forge call to its checkout and account

Accepted · [L08 §5.10](../spec/logic/L08-tools.md) · [L09 §5.4](../spec/logic/L09-guardrails.md) · [L20 §5.7](../spec/logic/L20-code.md)

## Context

An agent names a pull request, issue or pipeline in its coding session.
A number alone can refer to different objects after an account switch or a
change of project. A local branch and a pull request can both move while a
decision is pending.

## Decision

Use the same signed checkout selection as agent Git. Let Code validate
arguments and read the local branch and full object id without contacting a
remote. Keep a digest of the selected checkout and profile in the tool
operation. Rebuild that digest before dispatch, including the current
branch even if it points to the same commit. Forge owns the protocol
operations and the cache for the chosen remote and account. Tools owns
the policy decision, replay and session result. When an authorized call
discovers expiry, route it to the existing integration sign-in service
after rechecking the running step and account. The service owns the
deadline and reconnect decision. Keep the original tool failure after a
reconnect. Do not automatically retry an external effect.

## Consequences

A grant to another checkout or an approval for an earlier identity
cannot authorize the call. The read adds local Git work. An empty
repository can still read issues. Opening a pull request needs a pushed
head. Agents never receive the interactive panel's permissions.

## Alternatives considered

The stored worktree branch can lag behind an external Git command.
A new Git command runner in Forge would duplicate the invocation and trust
checks. Taking an account or repository from model input would make the
coding session's project binding optional.
