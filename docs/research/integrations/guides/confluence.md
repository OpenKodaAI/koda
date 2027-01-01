# Confluence setup

Choose your site and spaces. Check `searchConfluence` and `getConfluenceContent` separately from Jira tools. Use independent REST authorization for missing knowledge reads.

[Vendor instructions](https://support.atlassian.com/atlassian-ai-gateway/docs/how-to-upgrade-from-atlassian-mcp-v1-to-atlassian-mcp-v2) · [Evidence and open checks](../confluence.md)

Review the connection methods in order. `oauth-mcp`.

## Permissions to review

- Read data (read). `getAccessibleAtlassianResources`, `searchConfluence`, `getConfluenceContent`, `listConfluenceContent`, `listConfluenceSpaces`, `listConfluenceComments`
- Make changes (write). `createConfluenceContent`, `updateConfluenceContent`, `createConfluenceComment`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
