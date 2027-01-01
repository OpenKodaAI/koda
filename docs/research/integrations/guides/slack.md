# Slack setup

Create an internal workspace app. Review the proposed manifest against current MCP settings, disable token rotation and install it. Use confidential authorization or test user token compatibility in the secure form. For push, configure event_subscriptions.request_url with the reachable receiver and select message.channels, message.groups and app_mention as applicable. Enable a bot and app_mentions:read for bot mentions.

[Vendor instructions](https://docs.slack.dev/ai/slack-mcp-server/) · [Evidence and open checks](../slack.md)

Review the connection methods in order. `byo-oauth`, `token` (Authorization).

Register the supported loopback callbacks exactly. Confirm vendor support before entering credentials.

- `http://127.0.0.1:47613/oauth/callback`
- `http://127.0.0.1:47614/oauth/callback`
- `http://127.0.0.1:47615/oauth/callback`

## Permissions to review

- Read channels (read). `channels:read`, `channels:history`, `groups:history`
- Post messages (write). `chat:write`
- Add reactions (write). `reactions:write`
- Read direct messages (read). `im:read`, `im:history`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
