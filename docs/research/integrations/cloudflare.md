# Cloudflare

Public documentation reviewed 2026-12-16 for L16.

[Cloudflare's repository](https://github.com/cloudflare/mcp-server-cloudflare) places all three L16 servers under deprecated servers, namely `https://bindings.mcp.cloudflare.com/mcp`, `https://observability.mcp.cloudflare.com/mcp` and `https://dns-analytics.mcp.cloudflare.com/mcp`. The [current OAuth server](https://developers.cloudflare.com/agents/model-context-protocol/mcp-servers-for-cloudflare/) at `https://mcp.cloudflare.com/mcp` includes broad API execution. Review tool permissions before migration.

**Events.** [Generic notifications](https://developers.cloudflare.com/notifications/get-started/configure-webhooks/) send the configured value in `cf-webhook-auth`. This is a static header, insufficient for L18's signed-body presets. No API token, poll cursor or item version is required by the L18 inbound path.

**Host access (L16 §5.11).** Keep OAuth host revocation manual until concurrent grants and revocation of only the rotated host family via its original token are proven. [Rolling an API token](https://developers.cloudflare.com/fundamentals/api/how-to/roll-token/) invalidates the old value while preserving permissions.

**Unverified.** No authenticated session or webhook delivery was used. Bearer support across all three legacy servers, scope parity, dynamic signature, replay control, retries, retention, rate limits and receiver quota remain open.
