# Microsoft Graph for OneDrive and SharePoint

2026-12-16 · M5 public documentation review · `microsoft`

**Native authorization.** L16 selects a BYO Entra public client with
[authorization code and PKCE](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow)
until registration. Use delegated `Files.Read.All`, `Sites.Read.All` and `offline_access` subject to
tenant policy. Keep writes separate.
[Refresh](https://learn.microsoft.com/en-us/entra/identity-platform/refresh-tokens) returns a
replacement without revoking the previous token. Delete old local values and keep host removal
[manual](https://myapps.microsoft.com/). Never assume one refresh invalidates a lost host grant.

**L13 browse and sync.** Under `graph.microsoft.com/v1.0`, start at `/me/drive` or
[sites/{site-id}/drives](https://learn.microsoft.com/en-us/graph/api/drive-list). List
[children](https://learn.microsoft.com/en-us/graph/api/driveitem-list-children) by drive and item.
Parse
[driveItem](https://learn.microsoft.com/en-us/graph/api/resources/driveitem?view=graph-rest-1.0)
`id,name,parentReference,file.mimeType,folder,size,lastModifiedDateTime,eTag,cTag` as available. Use
drive plus item identity. Follow
[root/delta](https://learn.microsoft.com/en-us/graph/api/driveitem-delta?view=graph-rest-1.0)
through `@odata.nextLink`, apply `deleted` records and persist `@odata.deltaLink` after completion.
Restart enumeration on 410. Honor
[429 Retry-After](https://learn.microsoft.com/en-us/graph/throttling).

**Fetch constraint.**
[GET /drives/{drive-id}/items/{item-id}/content](https://learn.microsoft.com/en-us/graph/api/driveitem-get-content)
returns 302 to a preauthenticated URL. A Graph-only host list cannot guarantee downloads under L16
§5.12. Fail closed until destination validation is defined. Never log the URL or forward Graph
authorization.

**Pages.**
[List site pages](https://learn.microsoft.com/en-us/graph/api/sitepage-list?view=graph-rest-1.0) at
`/sites/{site-id}/pages/microsoft.graph.sitePage`.
[Get a page](https://learn.microsoft.com/en-us/graph/api/sitepage-get?view=graph-rest-1.0) with
`$expand=canvasLayout`. Extract `innerHtml` from text web parts. The response is structured JSON.
L13 sync is separate from L18, which defines no Graph webhook preset here.

**Not verified.** Hosted MCP registration and token reuse, independent grants, download
destinations, page-change coverage by drive delta and tenant quotas need controlled tests. No
account, installation or callback was exercised. This record alone cannot pass L16 AC 14.

## Sign-in review, 2027-01-02

**Redirects.** Entra ignores the port of `http://localhost` and compares the path
([rules](https://learn.microsoft.com/en-us/entra/identity-platform/reply-url)). One address is enough.
