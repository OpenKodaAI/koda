# 0168. Share CLI authority with the active session

## Context

A configured installation, an approved credential and an active session have different
lifetimes. A signed approval can expire while the host checks the login. The same
conversation can change its selected model. An idle process may span multiple turns.

## Decision

The composition root owns the installation registry, consent policy, bridge and CLI
engine. The existing session scheduler supplies the current agent, model, host and
permission ceiling. It acquires a scoped workspace through the same authority as
the tools. The lease ties the checkout and its materialized files to that selection.
The adapter verifies the lease before and after checking a login, including the
installation revision, before returning launch arguments.

An explicit host port supplies an allowlisted environment and determines where binary
discovery is permitted. A disabled port prevents command discovery even if a matching
program happens to be on the machine. Capability queries include the active session
when provided. The same policy produces the consent view and authorizes dispatch.

A rotation carries the identity of the account that the scheduler skipped
(R3285). An alternate login can finish an authorized turn as the original
cooldown expires. Recheck both the current selection and the alternate's
consent at every process boundary. Keep this comparison inside the engine,
without adding a public field or storing a second copy of the pin.

## Consequences

Account or workspace changes can stop an in-flight launch and require a fresh decision.
The owner can still resolve the problem in Providers. Background discovery starts
after recovery. Shutdown drains CLI consumers before closing project services.
A missing helper or a missing login cannot redirect a request to a billed API.

## Alternatives considered

A rotation flag alone cannot distinguish an alternate selected for this
attempt from a formerly pinned account. Checking the cooldown alone could
interrupt a valid turn when the cooldown expires.

Keeping a second runtime registry in the UI would allow display state to diverge
from dispatch. Caching a successful launch by session identifier alone would also
authorize a later participant or a different credential after a model change.
