# Microsoft Graph for Outlook, Teams, OneDrive and SharePoint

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

## Review of 2027-01-02

The public documentation was read again, for Outlook and Teams and for every step of the sign-in. No
account was used. Where this section differs from the text above, this section is right.

**Sign-in.** Four rules of Microsoft did not fit what Koda did:

- The v2.0 endpoint takes the resource from the scopes. Its
  [error codes](https://learn.microsoft.com/en-us/entra/identity-platform/reference-error-codes) list
  `AADSTS901002`, "The 'resource' request parameter isn't supported". People report it for
  [other MCP clients](https://github.com/microsoft/powerbi-modeling-mcp/issues/68). Koda sends none.
- An access token is for the API alone, and a client treats it as
  [opaque](https://learn.microsoft.com/en-us/entra/identity-platform/access-tokens). A Graph token of a work account is a JWT whose issuer names the
  tenant, and the catalogue has the template `{tenantid}`, so the check of L15 refused every one.
- The [answer with the token](https://learn.microsoft.com/en-us/graph/auth-v2-user) lists the granted
  permissions of Graph, without `offline_access`, and
  [may write them](https://learn.microsoft.com/en-us/entra/identity-platform/scopes-oidc) with
  `https://graph.microsoft.com/` in front. No scope of the catalogue requires `offline_access`.
- With one session in the browser, Microsoft uses that account without a question.
  [`prompt=select_account`](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow)
  asks which one, which a second account needs.

Permissions
[can be asked for at the sign-in](https://learn.microsoft.com/en-us/entra/identity-platform/permissions-consent-overview),
so the app registration needs no list of them.

**Permissions.** From the
[reference](https://learn.microsoft.com/en-us/graph/permissions-reference), delegated. None of them
needs the consent of an administrator, unless the tenant forbids its people to consent.

| Scope            | Permission                    | Personal account                     |
| ---------------- | ----------------------------- | ------------------------------------ |
| sign-in          | `User.Read`, `offline_access` | yes                                  |
| `read`           | `Files.Read.All`              | yes                                  |
| `sites.read`     | `Sites.Read.All`              | consent yes, the API of sites no     |
| `write`          | `Files.ReadWrite.All`         | yes, but no link for an organization |
| `mail.read`      | `Mail.Read`                   | yes                                  |
| `mail.write`     | `Mail.ReadWrite`              | yes                                  |
| `mail.send`      | `Mail.ReadWrite`, `Mail.Send` | yes                                  |
| `calendar.read`  | `Calendars.Read`              | yes                                  |
| `calendar.write` | `Calendars.ReadWrite`         | yes                                  |
| `teams.read`     | `Chat.Read`                   | no                                   |
| `teams.send`     | `ChatMessage.Send`            | no                                   |

Reading the messages of a channel needs `ChannelMessage.Read.All`, which needs an administrator, so
the connector has no tools for channels.

**Outlook mail.** [List and search](https://learn.microsoft.com/en-us/graph/api/user-list-messages)
([`$search`](https://learn.microsoft.com/en-us/graph/search-query-parameter) excludes `$orderby`),
[read](https://learn.microsoft.com/en-us/graph/api/message-get),
[attachments](https://learn.microsoft.com/en-us/graph/api/message-list-attachments) and
[their bytes](https://learn.microsoft.com/en-us/graph/api/attachment-get) (not for a link to a file in
the cloud), [draft](https://learn.microsoft.com/en-us/graph/api/user-post-messages),
[change](https://learn.microsoft.com/en-us/graph/api/message-update),
[send](https://learn.microsoft.com/en-us/graph/api/message-send),
[draft of a reply](https://learn.microsoft.com/en-us/graph/api/message-createreply) and
[move](https://learn.microsoft.com/en-us/graph/api/message-move), which takes the
[name `archive`](https://learn.microsoft.com/en-us/graph/api/resources/mailfolder). An id changes when
a message moves, unless every request asks for
[immutable ids](https://learn.microsoft.com/en-us/graph/outlook-immutable-id). `reply` writes the
recipients of the call over those that Outlook chose, because the direct
[reply](https://learn.microsoft.com/en-us/graph/api/message-reply) only adds to them.

**Outlook calendar.**
[Range](https://learn.microsoft.com/en-us/graph/api/calendar-list-calendarview),
[create](https://learn.microsoft.com/en-us/graph/api/user-post-events),
[change](https://learn.microsoft.com/en-us/graph/api/event-update),
[accept](https://learn.microsoft.com/en-us/graph/api/event-accept),
[tentative](https://learn.microsoft.com/en-us/graph/api/event-tentativelyaccept),
[decline](https://learn.microsoft.com/en-us/graph/api/event-decline),
[cancel](https://learn.microsoft.com/en-us/graph/api/event-cancel) (the organizer only) and
[delete](https://learn.microsoft.com/en-us/graph/api/event-delete). Graph emails the guests on create,
change, cancel and the delete of an organizer, so these tools carry `send`. `update_event` takes no
body: a new body would remove the text with the link of an online meeting.

**Teams.** [Chats](https://learn.microsoft.com/en-us/graph/api/chat-list),
[their messages](https://learn.microsoft.com/en-us/graph/api/chat-list-messages) and
[send](https://learn.microsoft.com/en-us/graph/api/chat-post-messages). Each page says "Not supported"
for a personal account.

**Files.** [Microsoft Search](https://learn.microsoft.com/en-us/graph/api/search-query) does not serve
a personal account, and the
[search of a drive](https://learn.microsoft.com/en-us/graph/api/driveitem-search) does. A download of a
personal OneDrive comes from `files.1drv.com` in
[the example of Microsoft](https://learn.microsoft.com/en-us/graph/api/driveitem-get-content), and from
`my.microsoftpersonalcontent.com` in
[reports of people](https://gitlab.gnome.org/GNOME/gvfs/-/issues/736). The second host is not
documented.

**Logo.** The four squares of
[Microsoft's guide for apps](https://learn.microsoft.com/en-us/entra/identity-platform/howto-add-branding-in-apps),
which asks not to alter them.

**Not verified.** No sign-in was made, with a work, school or personal account. Open: the refusal of
`resource` in practice, the form of `scope` in a real answer, the download host of a personal OneDrive,
and whether a tenant lets its people consent.

**Redirects.** Entra ignores the port of `http://localhost` and compares the path
([rules](https://learn.microsoft.com/en-us/entra/identity-platform/reply-url)). One address is enough.
