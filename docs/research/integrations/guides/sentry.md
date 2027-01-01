# Sentry setup

Choose the organization. For an API token use Sentry-Bearer. Use event:read for polling. Grant issue updates and app webhooks separately.

[Vendor instructions](https://github.com/getsentry/sentry-mcp) · [Evidence and open checks](../sentry.md)

Review the connection methods in order. `oauth-mcp`, `token` (Authorization).

## Permissions to review

- Read issues and events (read). `search_issues`, `search_events`, `get_issue_details`, `get_event_details`
- Resolve issues (write). `update_issue`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
