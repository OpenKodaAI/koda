# PagerDuty setup

Choose the US or EU site. Until a published client is admitted by the administrator, enter a scoped user API token. Incident acknowledgement needs separate authorization.

[Vendor instructions](https://docs.pagerduty.com/ai-automation/advance/pagerduty-mcp-server) · [Evidence and open checks](../pagerduty.md)

Review the connection methods in order. `oauth-mcp`, `token` (Authorization).

## Permissions to review

- Read data (read). `list_incidents`, `list_oncalls`, `get_incident`
- Make changes (write). `acknowledge_incident`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
