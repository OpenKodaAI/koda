# PagerDuty setup

Choose the US or EU site. Sign in through the browser with an app of your own, which a manager, an admin or the owner of the account creates, or enter a scoped user API token. The sign-in without an app opens once a published client is admitted. Incident acknowledgement needs separate authorization.

[Vendor instructions](https://docs.pagerduty.com/ai-automation/advance/pagerduty-mcp-server) · [Evidence and open checks](../pagerduty.md)

Review the connection methods in order. `oauth-mcp`, `byo-oauth`, `token` (Authorization).

## Your own app

The dialog has a shorter form of these steps, with the page to open and the values to copy.

1. In PagerDuty, open “Integrations”, “Developer Tools”, “App Registration” and select “New App”. This needs a manager, an admin or the owner of the account.
2. Add “OAuth” to the app, choose “Scoped OAuth” and select these permissions.

   `incidents.read oncalls.read users.read incidents.write`

3. Add these redirect URLs and save.

   - `http://127.0.0.1:47613/oauth/callback`
   - `http://127.0.0.1:47614/oauth/callback`
   - `http://127.0.0.1:47615/oauth/callback`

4. Copy the client ID and the client secret into the fields below.

## Permissions to review

- Read data (read). `list_incidents`, `list_oncalls`, `get_incident`
- Make changes (write). `acknowledge_incident`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
