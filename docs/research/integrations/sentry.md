# Sentry

Public documentation reviewed 2026-12-16 for L16.

The [official implementation](https://github.com/getsentry/sentry-mcp) shows `https://mcp.sentry.dev/mcp` and reserves Bearer for MCP OAuth. It supports `Authorization: Sentry-Bearer` for a separately supplied Sentry API token. This gives no evidence that a hosted MCP access token can be sent to the Sentry API.

**Events.** [Organization issues](https://docs.sentry.io/api/events/list-an-organizations-issues/) accept a Bearer token with `event:read`. Page via `cursor`, with `sort=new` for first seen or `sort=date` for last seen. Neither sort establishes a complete status-change cursor. [Rate limits](https://docs.sentry.io/api/ratelimits/) cover both requests per second and concurrency. [Integration webhooks](https://docs.sentry.io/organization/integrations/integration-platform/webhooks/) sign the original bytes with the client secret using HMAC-SHA256 hex in `Sentry-Hook-Signature`. `Request-ID` identifies the request.

**Synthetic signing test.** With 32 zero bytes as the HMAC key and exact UTF-8 input `{"source":"sentry"}`, the expected signature header value is `a5e5e10788eec5c46638447592a7f2eeed74ef32429ba05529159b02719de1ba`. This tests the signing calculation only. It does not validate delivery or replay checks.

**Host access (L16 §5.11).** Keep OAuth host revocation manual until concurrent grants and revocation of only the rotated host family via its original token are proven. Rotate copied keys at the issuer.

**Published example, 2026-12-29.** Neither the documentation nor the public serializer test shows a fixed value. Sentry has no vector and polls (R4111). See the [M7 check](verification.md#event-signatures-and-bridges-2026-12-29).

**Unverified.** No authenticated session or webhook delivery was used. OAuth issuance, status reconciliation, retry identity, vendor signature vector, retry schedule, retention, request quota and concurrent receiver count need confirmation.
