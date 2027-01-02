# Slack setup

Create an internal workspace app from the manifest and sign in through the browser with its client ID. The manifest turns PKCE on, so no secret is needed. Slack does not let an app turn PKCE off again. A user token in the secure form is the second way. For push, configure event_subscriptions.request_url with the reachable receiver and select message.channels, message.groups and app_mention as applicable. Enable a bot and app_mentions:read for bot mentions.

[Vendor instructions](https://docs.slack.dev/ai/slack-mcp-server/) · [Evidence and open checks](../slack.md)

Review the connection methods in order. `byo-oauth`, `token` (Authorization).

## Your own app

The dialog has a shorter form of these steps, with the page to open and the values to copy.

1. Open your Slack apps, select “Create New App”, then “From a manifest”, and choose your workspace. [api.slack.com](https://api.slack.com/apps)
2. Paste this manifest and create the app.
3. Open “Basic Information” and copy the client ID into the field below.

## Permissions to review

- Read channels (read). `channels:read`, `channels:history`, `groups:history`
- Post messages (write). `chat:write`
- Add reactions (write). `reactions:write`
- Read direct messages (read). `im:read`, `im:history`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
