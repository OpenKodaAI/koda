# ClickUp setup

Select a workspace and confirm the requested tools. Use a separate read-only API credential for intake and grant task management only for sync.

[Vendor instructions](https://developer.clickup.com/docs/connect-an-ai-assistant-to-clickups-mcp-server) · [Evidence and open checks](../clickup.md)

Review the connection methods in order. `oauth-mcp`.

## Permissions to review

- Read data (read). `clickup_search`, `clickup_get_task`, `clickup_get_document`
- Make changes (write). `clickup_create_task`, `clickup_update_task`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
