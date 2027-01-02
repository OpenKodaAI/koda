# HubSpot setup

Create a remote MCP auth app in your developer account. Confirm callback support and use PKCE. Restrict CRM reads to the selected objects. Use app permission for webhooks.

[Vendor instructions](https://developers.hubspot.com/docs/apps/developer-platform/build-apps/integrate-with-the-remote-hubspot-mcp-server) · [Evidence and open checks](../hubspot.md)

Review the connection methods in order. `byo-oauth`.

## Your own app

The dialog has a shorter form of these steps, with the page to open and the values to copy.

1. Open the MCP connectors of HubSpot and select “Create MCP connector”. [app.hubspot.com](https://app.hubspot.com/l/mcp-auth-apps/)
2. Name it “Koda” and add these redirect URLs.

   - `http://localhost:47613/oauth/callback`
   - `http://localhost:47614/oauth/callback`
   - `http://localhost:47615/oauth/callback`

3. Create it, then copy the client ID and the client secret into the fields below.

## Permissions to review

- Read data (read). `search_crm_objects`, `get_crm_objects`
- Make changes (write). `create_crm_object`, `update_crm_object`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
