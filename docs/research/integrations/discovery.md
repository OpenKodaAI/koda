# Public integration discovery on 2026-12-16

The [observation file](discovery.json) contains all 92 HTTPS GET results, including
80 successes and 12 other responses. Each entry retains the exact endpoint, status
and a projection of public metadata. These are observations for review. The app
must never load a destination from this file.

I used the L03 address classifier, required every resolved address to be global
and connected to one of those addresses with the original TLS server name. No
cookies, authorization, client registration, token exchange, redirects or tool
calls were involved. The timeout was eight seconds per request. Only JSON fields
on the allowlist were retained. HTML and other responses carry status only.
The data includes package metadata and documentation probes. A successful GET
of a guide does not establish a working connector. A failed GET of a path does
not rule out another path, method or registration.

The snapshot was read again on 2027-01-02. Seventeen results were added for the sign-in of the entries,
and seven for Magnific, Higgsfield, vidIQ and the package of Blender, all seven with status 200. The file
has 116 results since then. They went through the same projection. The counts above and the table below
are those of the first day. What each vendor takes today is in the [sign-in review](sign-in-review.md).

## Six required paths

| Entry        | Observed                                                                                                                                                                                                                                                 | Limit                                                                                                                                                                                                         |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GitHub       | The [API root](https://api.github.com/) returned a user route. The route returned 401 without a credential. The [OAuth App guide](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps) documents device authorization. | The root authorization metadata returned 404. Use the vendor flow, a supplied public client or an explicitly selected CLI or token. No application was registered.                                            |
| GitLab       | The [issuer](https://gitlab.com/.well-known/oauth-authorization-server) advertises device code, refresh, S256 and revocation. The user route returned 401.                                                                                               | The response lists secret-based token authentication. A registered non-confidential app and a real user are needed to test [public device authorization](https://docs.gitlab.com/api/oauth2/) and revocation. |
| Linear       | [Resource](https://mcp.linear.app/.well-known/oauth-protected-resource/mcp) and [issuer](https://mcp.linear.app/.well-known/oauth-authorization-server) match.                                                                                           | Public metadata advertises CIMD, DCR, S256 and token authentication method `none`.                                                                                                                            |
| Notion       | [Resource](https://mcp.notion.com/.well-known/oauth-protected-resource/mcp) and [issuer](https://mcp.notion.com/.well-known/oauth-authorization-server) match.                                                                                           | Same advertised methods. A real workspace must supply the tools and approve access.                                                                                                                           |
| Sentry       | [Resource](https://mcp.sentry.dev/.well-known/oauth-protected-resource/mcp) and [issuer](https://mcp.sentry.dev/.well-known/oauth-authorization-server) match.                                                                                           | Same advertised methods. Tenant identity and scopes were not tested.                                                                                                                                          |
| Hugging Face | The [resource](https://huggingface.co/.well-known/oauth-protected-resource/mcp) advertises a Bearer header. The [server guide](https://github.com/huggingface/hf-mcp-server/blob/main/README.md) documents tokens.                                       | GET on the MCP endpoint returned 405. The authorization metadata does not list public token authentication. Keep the fine-grained token option. No key was used.                                              |

The six paths have public evidence only. Owner configuration, actual consent,
identity, refresh, family revocation and delivery on real accounts remain external.

## Changes to selection and permissions

- [Atlassian](https://support.atlassian.com/atlassian-ai-gateway/docs/supported-tools/)
  documents the paginated flat listing with `tools=all`. The v2 resource
  document returned 200 and named a path-specific issuer. Both v1 metadata
  locations returned 404. Retain the issuer path and separate tool filters and
  grants for Jira, Confluence and Bitbucket.
- [Vercel](https://vercel.com/changelog/vercel-mcp-now-supports-client-id-metadata-documents)
  accepts published client documents. The metadata advertises DCR too. A listed
  endpoint alone cannot establish admission. [Zapier](https://zapier.com/mcp)
  offers a public MCP resource in addition to personal URLs. Airtable, Stripe
  and US1 Datadog advertise DCR with S256 and public token authentication.
  Check the issuer and capabilities separately for each regional endpoint.
- [Datadog](https://docs.datadoghq.com/mcp_server/setup/) includes UK1.
  [Stripe](https://docs.stripe.com/mcp) advises OAuth or an agent key ahead of
  the January 11, 2027 change. [Cloudflare](https://github.com/cloudflare/mcp-server-cloudflare)
  deprecates the three specialist servers. Their metadata still responded.
  A broader execution tool on the replacement server needs separate review.
- [Google](https://developers.google.com/workspace/guides/configure-mcp-servers)
  publishes Gmail, Calendar and Drive MCP resources. The three responses point
  to Google's account issuer. A controlled native API client remains necessary
  for the existing read paths. Substituting a new MCP grant for an API grant
  requires evidence of its audience and capabilities.

## Recheck procedure

Use the public endpoints recorded in the observation file. Compare the resource,
issuer and client methods with the bundled catalogue, preserving path components.
A new origin needs review before any request to it. Track issuer mismatches,
removed capabilities and changed paths separately from a network failure. Keep
an entry visible on failure and select only a supported fallback. The L16 AC 14
release check must produce its own dated result. This snapshot is not a record of
a scheduled job or of a published issue.
