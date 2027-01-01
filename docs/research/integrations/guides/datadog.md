# Datadog setup

Select the site first. Confirm discovery on that site or enter a scoped PAT. Legacy key pairs require both the API and application key in the secure form.

[Vendor instructions](https://docs.datadoghq.com/mcp_server/setup/) · [Evidence and open checks](../datadog.md)

Review the connection methods in order. `oauth-mcp`, `token` (Authorization), `token` (dd-api-key).

## Permissions to review

- Read data (read). `search_datadog_logs`, `search_datadog_metrics`, `get_datadog_monitor`
- Make changes (write). `create_datadog_monitor`, `update_datadog_monitor`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
