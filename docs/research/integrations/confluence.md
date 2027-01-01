# Confluence

Public documentation reviewed 2026-12-16 for L16.

Follow the [Atlassian upgrade guide](https://support.atlassian.com/atlassian-ai-gateway/docs/how-to-upgrade-from-atlassian-mcp-v1-to-atlassian-mcp-v2) for `https://mcp.atlassian.com/v2/mcp` with [OAuth 2.1](https://support.atlassian.com/atlassian-ai-gateway/docs/configure-oauth-2-1/). The [v2 tool catalogue](https://support.atlassian.com/atlassian-rovo-mcp-server/docs/supported-tools/) documents `searchConfluence` (CQL) and `getConfluenceContent`. The `?tools=all` option exposes a flat paginated list. Check all pages and enforce the Confluence tool filter separately from Jira.

**Knowledge.** L13 should fall back to the separate REST credential if the selected tools are absent. L18 §5.7.1 does not list a dedicated Confluence event source, so webhook fields are outside this record.

**Host access (L16 §5.11).** Use manual revocation pending proof that two grants can coexist and that revoking the original refresh token after rotation invalidates only the host family.

**Unverified.** No authenticated session or webhook delivery was used. Tool response shapes, child traversal, rate limits, registration, distinct grants for Jira and Confluence, and REST acceptance of MCP credentials remain open.
