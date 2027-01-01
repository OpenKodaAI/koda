# Jira

Public documentation reviewed 2026-12-16 for L16.

[Atlassian v2](https://support.atlassian.com/atlassian-ai-gateway/docs/how-to-upgrade-from-atlassian-mcp-v1-to-atlassian-mcp-v2) uses `https://mcp.atlassian.com/v2/mcp` with [OAuth 2.1](https://support.atlassian.com/atlassian-ai-gateway/docs/configure-oauth-2-1/). [Tools](https://support.atlassian.com/atlassian-rovo-mcp-server/docs/supported-tools/) include `getJiraIssue` and `searchJiraIssuesUsingJql`. Use `?tools=all` for a flat, paginated list. Confirm the tool schema before importing. For REST, use an independently authorized Cloud account pending evidence of MCP token acceptance.

**Tasks and events.** [Comment creation](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-comments/) accepts `properties` in the POST body. Set `koda.outbox` there and [read the property](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-comment-properties/) before retrying. [Enhanced JQL search](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-search/) uses `nextPageToken`. L18 pairs issue update time with changelog ID. [Cloud webhooks](https://developer.atlassian.com/cloud/jira/platform/webhooks/) include a signing example for `X-Hub-Signature` (`sha256=` plus body HMAC hex) on secret-backed hooks. OAuth app hooks instead use signed bearer authentication, with five hooks per app, user and tenant. Deduplicate `X-Atlassian-Webhook-Identifier` within the tenant. Up to five retries occur 5–15 minutes apart, subject to outage throttling.

**Synthetic signing test.** With 32 zero bytes as the HMAC key and exact UTF-8 input `{"source":"jira"}`, the expected signature header value is `sha256=56aa1601177e5ad0d50d23be22220896af87c15e97aed82e5816d1a874b9ff5f`. This tests the signing calculation only. It does not validate delivery or replay checks.

**Host access (L16 §5.11).** Use manual revocation pending proof that two grants can coexist and that revoking the original refresh token after rotation invalidates only the host family.

**Published example, 2026-12-29.** The documented example for admin webhooks reproduces. OAuth 2.0 webhooks carry a bearer token instead and are not covered by it. See the [M7 check](verification.md#event-signatures-and-bridges-2026-12-29).

**Sites and tools, 2026-12-29.** [Every tool call needs a `cloudId`](https://support.atlassian.com/atlassian-rovo-mcp-server/docs/supported-tools/), and `getAccessibleAtlassianResources` is the documented first call. The [list of the second version](https://developer.atlassian.com/cloud/rovo-mcp/guides/supported-tools/) has `listJiraProjects`, `listJiraIssueTransitions` and `addOrEditJiraIssueComment` where the first one had other names. It documents no answers.

**Unverified.** No authenticated session or webhook delivery was used. Comment recovery after connection loss, admin hook quotas, API rates, retention, simultaneous grants and Data Center parity remain open.
