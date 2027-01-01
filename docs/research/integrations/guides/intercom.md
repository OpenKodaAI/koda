# Intercom setup

Check the workspace region first. Use MCP in the US. Use a regional REST application or access token in EU and AU. Keep conversation reads separate from replies and app webhooks.

[Vendor instructions](https://developers.intercom.com/docs/guides/mcp) · [Evidence and open checks](../intercom.md)

Review the connection methods in order. `oauth-mcp`, `byo-oauth`, `token` (Authorization).

Register the supported loopback callbacks exactly. Confirm vendor support before entering credentials.

- `http://127.0.0.1:47613/oauth/callback`
- `http://127.0.0.1:47614/oauth/callback`
- `http://127.0.0.1:47615/oauth/callback`

## Permissions to review

- Read data (read). `search_conversations`, `search_contacts`, `search_articles`
- Make changes (write). `reply`, `add_note`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
