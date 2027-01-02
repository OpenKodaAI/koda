# Asana setup

Register an application in the Asana developer console. Enter its ID and secret using the secure form. Use a separate API application to receive events.

[Vendor instructions](https://developers.asana.com/docs/using-asanas-mcp-server) · [Evidence and open checks](../asana.md)

Review the connection methods in order. `byo-oauth`.

## Your own app

The dialog has a shorter form of these steps, with the page to open and the values to copy.

1. Open your Asana apps, select “Create new app” and choose “MCP app”. [app.asana.com](https://app.asana.com/0/my-apps)
2. Under “OAuth”, add these redirect URLs.

   - `http://127.0.0.1:47613/oauth/callback`
   - `http://127.0.0.1:47614/oauth/callback`
   - `http://127.0.0.1:47615/oauth/callback`

3. Under “Manage distribution”, choose the workspaces that may use it and save.
4. Copy the client ID and the client secret into the fields below.

## Permissions to review

- Read data (read). `asana_search_tasks`, `asana_get_task`, `asana_get_project`
- Make changes (write). `asana_create_task`, `asana_update_task`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
