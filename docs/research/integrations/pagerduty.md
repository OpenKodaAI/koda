# PagerDuty

Public documentation reviewed 2026-12-16 for L16.

[MCP setup](https://docs.pagerduty.com/ai-automation/advance/pagerduty-mcp-server) lists `https://mcp.pagerduty.com/mcp` (US) and `https://mcp.eu.pagerduty.com/mcp` (EU). CIMD applies to supported clients with an admin-installed app. Other clients can register an OAuth app. Dynamic registration is unavailable. The [endpoint reference](https://docs.pagerduty.com/developer/api/reference/mcp/pagerduty-mcp-api/mcp-root) accepts `Authorization: Token token=<key>` or OAuth Bearer.

**Events.** Use a separate incident API credential unless the account already holds a suitable API key. [List incidents](https://docs.pagerduty.com/developer/api/reference/rest/incidents/list-incidents) uses incidents.read for scoped OAuth, accepts a date range of up to six months and returns last_status_change_at. [V3 subscriptions](https://support.pagerduty.com/main/docs/webhooks) allow ten hooks per service, team or account scope. [Signature validation](https://docs.pagerduty.com/developer/verifying-webhook-signatures) checks the comma-separated `v1=` entries in `X-PagerDuty-Signature` against HMAC-SHA256 of the request body.

**Synthetic signing test.** With 32 zero bytes as the HMAC key and exact UTF-8 input `{"source":"pagerduty"}`, the expected signature header value is `v1=33ce08e15ccf990013ea7df42769f081c419abf6eafc4db137c70a3c1570e5c5`. This tests the signing calculation only. It does not validate delivery or replay checks.

**Host access (L16 §5.11).** Keep OAuth host revocation manual until concurrent grants and revocation of only the rotated host family via its original token are proven. Users can [delete personal REST keys](https://docs.pagerduty.com/account-admin/api-access-keys) in their profile.

**Published example, 2026-12-29.** The signing example in the test of the Go library in PagerDuty's organization reproduces. The documentation shows header values without key or body. See the [M7 check](verification.md#event-signatures-and-bridges-2026-12-29).

**Unverified.** No authenticated session or webhook delivery was used. Client eligibility, MCP OAuth reuse, L18 `since` coverage for later status changes, `last_status_change_at` stability, retry timing, retention, and rate limits remain open.

## Sign-in review, 2027-01-02

**Own app.** An app with Scoped OAuth has a client ID and a secret, and takes redirects to this computer. It
is the way through the browser until PagerDuty admits a published client of Koda. The European server uses the
same issuer.
