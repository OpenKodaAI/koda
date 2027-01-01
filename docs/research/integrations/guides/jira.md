# Jira setup

Choose the Cloud site and review only Jira tools. Use read:jira-work for issues. Add write:jira-work for sync. Authorize hook administration separately and preserve comment properties.

[Vendor instructions](https://support.atlassian.com/atlassian-ai-gateway/docs/how-to-upgrade-from-atlassian-mcp-v1-to-atlassian-mcp-v2) · [Evidence and open checks](../jira.md)

Review the connection methods in order. `oauth-mcp`.

## Permissions to review

- Read issues (read). `getAccessibleAtlassianResources`, `getJiraIssue`, `searchJiraIssuesUsingJql`, `listJiraIssueComments`, `listJiraProjects`, `listJiraProjectIssueTypesMetadata`, `listJiraIssueTransitions`
- Update issues (write). `createJiraIssue`, `editJiraIssue`, `transitionJiraIssue`, `addOrEditJiraIssueComment`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
