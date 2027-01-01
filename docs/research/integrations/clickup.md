# ClickUp

Public documentation reviewed 2026-12-16 for L16.

[ClickUp MCP](https://developer.clickup.com/docs/connect-an-ai-assistant-to-clickups-mcp-server) at `https://mcp.clickup.com/mcp` documents OAuth 2.1 with PKCE S256, CIMD and dynamic registration. Use a separate API credential for intake until MCP token acceptance is demonstrated.

**Events.** [Team task queries](https://developer.clickup.com/reference/getfilteredteamtasks) accept `date_updated_gt` in epoch milliseconds. Reconcile ties on `date_updated` and avoid treating it as a field history ID. [Token limits](https://developer.clickup.com/docs/rate-limits) per minute are 100 for FreeForever, Unlimited and Business, 1,000 for Business Plus or 10,000 for Enterprise tiers. [Webhook verification](https://developer.clickup.com/docs/webhooksignature) uses the per-hook secret and HMAC-SHA256 hex over the body in `X-Signature`. [Delivery](https://developer.clickup.com/docs/webhookhealth) stops attempting the event after five failed attempts.

**Synthetic signing test.** With 32 zero bytes as the HMAC key and exact UTF-8 input `{"source":"clickup"}`, the expected signature header value is `a04ee5e8d1e22198ced3190c0ae0dba623e1f359c4a2694c8931ea525d054e7c`. This tests the signing calculation only. It does not validate delivery or replay checks.

**Host access (L16 §5.11).** Use manual revocation pending proof that two grants can coexist and that revoking the original refresh token after rotation invalidates only the host family.

**Published example, 2026-12-29.** The documented example does not reproduce. Its value has 27 digits, a SHA-256 value has 64. ClickUp has no vector and polls (R4111). See the [M7 check](verification.md#event-signatures-and-bridges-2026-12-29).

**Unverified.** No authenticated session or webhook delivery was used. Retry timing, retention, multi-receiver capacity and granted scopes need confirmation.
