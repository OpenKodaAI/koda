# 0145. Derive repository egress from the active checkout review

Accepted · [L09 §§5.9, 5.11](../spec/logic/L09-guardrails.md) · [L20 §5.15](../spec/logic/L20-code.md)

## Context

A project name in the UI and the agent's most recent repository are both
ambiguous when sessions run concurrently. A remote can change between
adding the repository and dispatch. The proxy needs a synchronous answer
for each connection. It cannot start Git on this path.

## Decision

Before dispatch, ask the project service to check the session's worktree
and compare its Git configuration with the signed review. Extract the
supported local remote hostnames from those same settings. Keep that set,
checkout identity and a synchronous validity check with the active run.
The proxy joins the requesting agent and run to the conversation, matches
its checkout to the grant, and evaluates normal egress policy against the
repository id and the reviewed hosts. Remove the grant on driver exit.

Directory scope uses the same project resolver for both run and session
lookups. Recheck the canonical roots before using them. Key the sandbox
cache by the checkout id so removal can target that cache.

## Consequences

A plan run needs the review even though it holds no writer. A removed or
revoked checkout cannot continue to use this grant. A configuration edit
cannot add destinations to a running grant. The next dispatch needs a new
review if the hash differs. Runtime grants do not survive restart. No
remote URL, account or credential is stored in an approval or copied into
the proxy.

## Alternatives considered

Persisting a second list of remote destinations would introduce a separate
invalidation path. Looking up Git settings on every connection could
authorize a destination outside the reviewed set and block the proxy on
filesystem work. A run-scoped snapshot keeps the authority tied to one
review while still honoring revocations and narrower live rules.
