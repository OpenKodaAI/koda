# 0104. Bind a model-call challenge to a local sign-in

## Context

A model call may discover insufficient scopes or lose its grant. A background
run has no desktop authority. A successful account exchange may still fail
identity verification, and repeating a mutating call can duplicate its effects.

## Decision

Park the live run with a sign-in input and a link to the existing consent UI.
Keep the pending challenge in the Core. Let an authenticated local client start
the OAuth attempt. Verify the peer, owner, prior generation and issuer again
when publishing the grant. Settle account waits only on adoption. Use the
session log to expire abandoned inputs on restart.

## Consequences

A timeout cannot authorize a later publication. The model receives the
original call failure and any new call needs the normal grant and tool checks.
The inbox and session history contain identifiers, never challenge values.

## Alternatives considered

Opening the browser on behalf of an agent invents user authority. Watching
grant changes alone cannot distinguish refresh from deliberate reconsent.
