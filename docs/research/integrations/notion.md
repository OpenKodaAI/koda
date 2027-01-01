# Notion

Public documentation reviewed 2026-12-16 for L16.

[Hosted MCP](https://developers.notion.com/guides/mcp/get-started-with-mcp) uses OAuth at `https://mcp.notion.com/mcp`. The [client guide](https://developers.notion.com/guides/mcp/build-mcp-client) specifies PKCE, CIMD when advertised and dynamic registration as a fallback. The guide reports about eight hours for access (use `expires_in`), refresh rotation on every use and a 180-day refresh limit from authorization. Route requests through the desktop when access exceeds the two-hour host limit. Replaying a retired refresh token can invalidate the grant. The [tool reference](https://developers.notion.com/guides/mcp/tools-search) names `notion-search` and `notion-fetch`. L13 should confirm both at connect and use its separate REST credential if either is absent.

**Credential matching.** The [MCP tool reference](https://developers.notion.com/guides/mcp/tools-search-reference) documents a no-argument `notion-get-self` tool with separate user and workspace IDs. The [current bot endpoint](https://developers.notion.com/reference/get-self) returns a [bot object](https://developers.notion.com/reference/user) including `bot.workspace_id`. Match the workspace IDs before attaching a second credential. The REST probe uses a [single-page search](https://developers.notion.com/reference/post-search) and reads the returned page before reporting content access. No page is an inconclusive read test. Live account verification is outstanding.

**Events.** Use the internal integration token for [REST search](https://developers.notion.com/reference/post-search), ordered by `last_edited_time` and paged using `start_cursor`. A title search cannot prove a complete change feed. [Request budgets](https://developers.notion.com/reference/request-limits) per connection are 600 per minute for Business and Enterprise or 180 otherwise. [Webhook signing](https://developers.notion.com/reference/webhooks) uses the verification token, HMAC-SHA256 over the body and `X-Notion-Signature` with `sha256=`. [Delivery](https://developers.notion.com/reference/webhooks-events-delivery) retries up to eight times over roughly 24 hours.

**Synthetic signing test.** With 32 zero bytes as the HMAC key and exact UTF-8 input `{"source":"notion"}`, the expected signature header value is `sha256=c81f72daa94654626a7901ffa188b730f39f2151227fc14c69dc2b4a65bc495e`. This tests the signing calculation only. It does not validate delivery or replay checks.

**Host access (L16 §5.11).** Use manual revocation pending proof that two grants can coexist and that revoking the original refresh token after rotation invalidates only the host family.

**Published example, 2026-12-29.** The documented `X-Notion-Signature` value reproduces from the documented token and the compact body. See the [M7 check](verification.md#event-signatures-and-bridges-2026-12-29).

**Unverified.** No authenticated session or webhook delivery was used. Live tools, descendant traversal, MCP token reuse at REST, retention and concurrent hook count remain open.
