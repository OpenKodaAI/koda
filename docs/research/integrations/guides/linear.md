# Linear setup

Approve a workspace or supply a personal API key. Limit API access to read for event polling. Authorize comment creation and webhook administration separately.

[Vendor instructions](https://linear.app/docs/mcp) · [Evidence and open checks](../linear.md)

Review the connection methods in order. `oauth-mcp`, `token` (Authorization).

## Permissions to review

- Read issues (read). `list_issues`, `get_issue`, `list_projects`, `list_cycles`, `list_comments`, `search_issues`, `list_teams`
- Create and update issues (write). `create_issue`, `update_issue`, `save_issue`
- Comment (write). `create_comment`
- Manage workflows (write). `update_team`, `update_template`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
