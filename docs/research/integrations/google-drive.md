# Google Drive

2026-12-16 · M5 public documentation review · `google-drive`

[Workspace MCP](https://developers.google.com/workspace/guides/configure-mcp-servers) at
`https://drivemcp.googleapis.com/mcp/v1` requires a configured client. Google states it does not
expose DCR. CIMD and REST reuse of an MCP token remain unconfirmed.

**Native authorization.** Use a registered
[Desktop OAuth client](https://developers.google.com/identity/protocols/oauth2/native-app) with
loopback redirect and PKCE S256. Until Koda's registration and scope review, use a user-owned
client. Respect `expires_in` and retain refresh credentials locally.
[External Testing projects](https://developers.google.com/identity/protocols/oauth2) have a
seven-day refresh lifetime for these scopes.

**Review scope.**
[Google’s restricted-scope guidance](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification)
ties annual assessment to restricted data accessed through third-party servers. Review actual model,
host and relay flows before deciding applicability. This is separate from consent-screen
verification.

**Revocation.**
[Google documents project-wide effects](https://developers.google.com/identity/protocols/oauth2/web-server)
for the consenting account. POST `https://oauth2.googleapis.com/revoke` can invalidate sibling
grants across clients and services. Warn before disconnect. Keep host revocation
[manual](https://myaccount.google.com/connections) and never promise independent removal.

**L13 discovery.** On `www.googleapis.com/drive/v3`,
[drive.file](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) covers
selected files. Full discovery needs restricted `drive.readonly`. Obtain
[changes.getStartPageToken](https://developers.google.com/workspace/drive/api/guides/manage-changes)
before the initial scan. Page
[files.list](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/list) with
`q` scoped to selected parents, `nextPageToken` and `incompleteSearch`. Request
[file fields](https://developers.google.com/workspace/drive/api/reference/rest/v3/files)
`id,name,parents,mimeType,modifiedTime,version,trashed,size`. Treat `version` as an int64 string.
Never infer removals from a partial scan.

**L13 fetch and sync.** Use
[files.get with alt=media](https://developers.google.com/workspace/drive/api/guides/manage-downloads)
for blobs within Koda’s 25 MiB cap.
[files.export](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/export)
limits exports to 10 MB.
[Formats](https://developers.google.com/workspace/drive/api/guides/ref-export-formats) include
zipped HTML for Docs (`application/zip`), first-sheet-only `text/csv` for Sheets and `text/plain`
for Slides. Never index ZIP bytes as HTML or report all worksheets covered by one CSV.

Page
[changes.list](https://developers.google.com/workspace/drive/api/reference/rest/v3/changes/list)
from `pageToken`, follow `nextPageToken`, then commit `newStartPageToken`.
[Change fields](https://developers.google.com/workspace/drive/api/reference/rest/v3/changes) include
`fileId,removed,file`. Check selection membership again after moves. Deduplicate by file ID and
version when present. The starting page token does not expire.

**Events.** [changes.watch](https://developers.google.com/workspace/drive/api/guides/push) channels
last at most seven days. L18 compares `X-Goog-Channel-Token` in constant time, binds channel and
resource IDs, and deduplicates `X-Goog-Message-Number` per channel. This is a bearer check, without
a body signature. Local check with synthetic labels A and B accepts A only on channel A with token A
and rejects its duplicate. Google describes exponential backoff for 500/502/503/504 with its API
client library. Observe
[per-minute quota units](https://developers.google.com/workspace/drive/api/guides/limits).

**Not verified.** Exact retry horizon, simultaneous receiver limit, consent, superseded-token
handling and effective project quotas require controlled configuration. No account, installation or
callback was exercised. This record alone cannot pass L16 AC 14.
