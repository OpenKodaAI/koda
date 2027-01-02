# Vercel

Public documentation reviewed 2026-12-16 for L16.

[Vercel MCP](https://vercel.com/docs/agent-resources/vercel-mcp) at `https://mcp.vercel.com` supports [CIMD without prior manual client review](https://vercel.com/changelog/vercel-mcp-now-supports-client-id-metadata-documents). The client still needs a published metadata document and user consent. Until the owner supplies a domain, use the L16 team-scoped native token path where available.

**Events.** [List deployments](https://vercel.com/docs/rest-api/reference/endpoints/deployments/list-deployments) uses Bearer authorization at `https://api.vercel.com/v7/deployments` with `since` and `teamId`. Reconcile deployment ID and state because a creation watermark alone can miss later transitions. [Webhook authentication](https://vercel.com/docs/webhooks/webhooks-api) is `x-vercel-signature` with hex HMAC-SHA1 over the body. Delivery retries for up to 24 hours before discarding the event. Use the [appropriate secret](https://vercel.com/docs/webhooks) for an account or integration hook.

**Synthetic signing test.** With 32 zero bytes as the HMAC key and exact UTF-8 input `{"source":"vercel"}`, the expected signature header value is `ece853eb949f96618af0859d2427c36861a45c25`. This tests the signing calculation only. It does not validate delivery or replay checks.

**Host access (L16 §5.11).** Keep OAuth host revocation manual until concurrent grants and revocation of only the rotated host family via its original token are proven. Rotate copied keys at the issuer.

**Published example, 2026-12-29.** The documentation shows code and no value. Vercel has no vector and polls (R4111). See the [M7 check](verification.md#event-signatures-and-bridges-2026-12-29).

**Unverified.** No authenticated session or webhook delivery was used. MCP token reuse at REST, loopback acceptance, event history retention, polling completeness, rate limits, vendor signature vector and receiver count remain open.

## Sign-in review, 2027-01-02

**Admission.** The metadata lists a registration endpoint. The
[documentation](https://vercel.com/docs/agent-resources/vercel-mcp) limits the server to clients with a
published document and to reviewed ones. So Koda closes the browser sign-in until it has a document, and
offers the token.
