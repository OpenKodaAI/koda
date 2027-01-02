# Vercel setup

Create an access token that is restricted to the team. The browser sign-in opens once a project client is published or supplied. Limit event intake to deployment reads. Authorize redeploys and production promotion separately.

[Vendor instructions](https://vercel.com/docs/agent-resources/vercel-mcp) · [Evidence and open checks](../vercel.md)

Review the connection methods in order. `oauth-mcp`, `token` (Authorization).

## Permissions to review

- Read deployments (read). `list_projects`, `list_deployments`, `get_deployment`, `get_build_logs`, `get_runtime_logs`, `list_env_names`
- Promote deployments (write). `redeploy`, `promote`, `set_env`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
