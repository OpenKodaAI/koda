# Linear

Public documentation reviewed 2026-12-16 for L16.

[Linear MCP](https://linear.app/docs/mcp) documents OAuth 2.1 with dynamic registration at `https://mcp.linear.app/mcp`, optional `/readonly`, and direct Bearer access with a Linear API key or OAuth token. [Linear OAuth](https://linear.app/developers/oauth-2-0-authentication) warns that an old token can fail to revoke the current authorization. The general authorization-code flow defaults to 24-hour access and rotating 30-day refresh tokens. Check the actual MCP lifetime before applying L16’s two-hour host limit. Do not rely on `POST /oauth/revoke` with a superseded host token.

**Tasks and events.** The [published SDK schema](https://github.com/linear/linear-node-sdk/blob/master/schema.md) includes optional `CommentCreateInput.id`. L17 should still exercise UUID v5 creation and read-back after a lost response against the current schema. Use a separate GraphQL credential pending proof of MCP token acceptance. [Page by cursor](https://linear.app/developers/pagination) and reconcile `updatedAt` ties before committing L18's watermark. [Hourly limits](https://linear.app/developers/rate-limiting) are 2,500 requests for API keys and 5,000 for OAuth, plus complexity budgets. [Webhooks](https://linear.app/developers/webhooks) use raw-body HMAC-SHA256 hex in `Linear-Signature`, `webhookTimestamp` in milliseconds (one minute tolerance) and `Linear-Delivery`. Retries follow after one minute, one hour and six hours.

**Synthetic signing test.** With 32 zero bytes as the HMAC key and exact UTF-8 input `{"source":"linear"}`, the expected signature header value is `c16b7f7977a1efe8de98304dc38bfb50352dc077cdc563407655450318398e4c`. This tests the signing calculation only. It does not validate delivery or replay checks.

**Issue reads (L17).** [Linear’s MCP integration guide](https://linear.app/integrations/slack)
lists `list_issues` for filtered discovery and `get_issue` for a single issue.
Both appear in the release catalogue. The guide does not establish a separate
`search_issues` operation. M7 must inspect the authorized list and schemas before
import, including pagination and the response fields needed for refresh.

**Host access (L16 §5.11).** Keep OAuth host revocation manual until concurrent grants and revocation of only the rotated host family via its original token are proven. [Workspace administrators](https://linear.app/docs/api-and-webhooks) can revoke personal keys and restrict who can create them.

**Published example, 2026-12-29.** The documentation shows a signature without key or body, and the SDK tests compute theirs. Linear has no vector and polls until an owner account delivers one (R4111). See the [M7 check](verification.md#event-signatures-and-bridges-2026-12-29).

**Unverified.** No authenticated session or webhook delivery was used. Live issue search and fetch tool names, history IDs, comment deduplication, vendor signature vector, retention and per-resource hook capacity remain open.
