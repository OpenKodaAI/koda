# 0148. Scope native capabilities to an account and call

## Context

A project branch, an attachment and a deployment setting have different
owners. A vendor token does not authorize any local repository, blob store
or arbitrary secret. File APIs can return short-lived links to other origins.

## Decision

Keep strict catalogue handlers behind the existing per-account client.
Inject Git execution when composing the connector. Carry blob creation
and environment form consumption on the individual call. Check GitLab's
project and object format before the Git operation. A Vercel setting accepts
a form ID bound by the caller to the account, team, project, key and target.
Validate Graph item and drive metadata before sending a separate unsigned
request to a matching SharePoint tenant. Reject redirects on both exchanges.
Keep app grants ephemeral. Exchange client credentials on demand at the
account's pinned Shopify shop or the Zoom token endpoint.

## Consequences

Missing capabilities fail closed. A client grant costs one extra exchange
per operation. Unsupported file hosts remain unavailable. A deployment
promotion receipt confirms submission only. Uncertain writes stay uncertain.

## Alternatives considered

Global callbacks cannot reliably identify the active session. Accepting
an arbitrary download URL or forwarding the API session to storage would
expand access beyond the account's approved destination. Reusing OAuth
client credentials as bearer tokens would skip the issuer's grant check.
