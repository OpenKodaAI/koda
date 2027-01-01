# Airtable

Public documentation reviewed 2026-12-16 for L16.

[Airtable MCP](https://support.airtable.com/articles/9897799762-Using-the-Airtable-MCP-server) at `https://mcp.airtable.com/mcp` supports OAuth with dynamic registration and personal access tokens. Organization policy may require approval. Use a separately scoped PAT for events unless a suitable PAT already backs the connection.

**Events.** [Creation](https://airtable.com/developers/web/api/create-a-webhook) permits ten webhooks per base and two per OAuth integration per base. [List payloads](https://airtable.com/developers/web/api/list-webhook-payloads) by `cursor` after each notification. Listing renews an active expiring hook for seven days. [Webhook rules](https://airtable.com/developers/web/api/webhooks-overview) permit five requests per second per base, retry pings up to 13 times over about one day, and retain past payloads for seven days after expiration. Check `X-Airtable-Content-MAC` against `hmac-sha256=` plus the hex HMAC-SHA256 of the body using the base64-decoded MAC secret.

**Synthetic signing test.** With 32 zero bytes as the HMAC key and exact UTF-8 input `{"source":"airtable"}`, the expected signature header value is `hmac-sha256=c6eaafcf226c443765db7c1db3edd420299badda5e320cf6ce7771a40e0aed4a`. This tests the signing calculation only. It does not validate delivery or replay checks.

**Host access (L16 §5.11).** Keep OAuth host revocation manual until concurrent grants and revocation of only the rotated host family via its original token are proven. [Airtable Developer Hub](https://support.airtable.com/articles/9934989703-Creating-personal-access-tokens) can regenerate or delete a PAT.

**Published example, 2026-12-29.** The documentation shows code and no value. Airtable has no vector and polls (R4111). See the [M7 check](verification.md#event-signatures-and-bridges-2026-12-29).

**Unverified.** No authenticated session or webhook delivery was used. OAuth reuse at REST, vendor signature vector, cursor recovery after expiry and distinct desktop and host registration remain open.
