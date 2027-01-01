# HubSpot setup

Create a remote MCP auth app in your developer account. Confirm callback support and use PKCE. Restrict CRM reads to the selected objects. Use app permission for webhooks.

[Vendor instructions](https://developers.hubspot.com/docs/apps/developer-platform/build-apps/integrate-with-the-remote-hubspot-mcp-server) · [Evidence and open checks](../hubspot.md)

Review the connection methods in order. `byo-oauth`.

Register the supported loopback callbacks exactly. Confirm vendor support before entering credentials.

- `http://127.0.0.1:47613/oauth/callback`
- `http://127.0.0.1:47614/oauth/callback`
- `http://127.0.0.1:47615/oauth/callback`

## Permissions to review

- Read data (read). `search_crm_objects`, `get_crm_objects`
- Make changes (write). `create_crm_object`, `update_crm_object`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
