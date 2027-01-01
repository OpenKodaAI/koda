# Cloudflare setup

Check each specialist resource and authorization separately. Use scoped API tokens only for approved destinations. Do not transfer a grant to a general code execution tool.

[Vendor instructions](https://github.com/cloudflare/mcp-server-cloudflare) · [Evidence and open checks](../cloudflare.md)

Review the connection methods in order. `oauth-mcp`, `token` (Authorization).

## Permissions to review

- Read data (read). `workers_list`, `workers_get_worker`, `dns_analytics_query`, `observability_query`
- Make changes (write). `workers_deploy`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
