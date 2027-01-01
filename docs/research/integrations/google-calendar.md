# Google Calendar

2026-12-16 · M5 public documentation review · `google-calendar`

[Workspace MCP](https://developers.google.com/workspace/guides/configure-mcp-servers) at
`https://calendarmcp.googleapis.com/mcp/v1` requires a configured client. Google states it does not
expose DCR. CIMD and REST reuse of an MCP token remain unconfirmed.

**Native authorization.** Use a registered
[Desktop OAuth client](https://developers.google.com/identity/protocols/oauth2/native-app) with
loopback redirect and PKCE S256. Until Koda's registration and scope review, use a user-owned
client. Respect `expires_in` and retain refresh credentials locally.
[External Testing projects](https://developers.google.com/identity/protocols/oauth2) have a
seven-day refresh lifetime for these scopes.

**Revocation.**
[Google documents project-wide effects](https://developers.google.com/identity/protocols/oauth2/web-server)
for the consenting account. POST `https://oauth2.googleapis.com/revoke` can invalidate sibling
grants across clients and services. Warn before disconnect. Keep host revocation
[manual](https://myaccount.google.com/connections) and never promise independent removal.

**Events.** On `www.googleapis.com/calendar/v3`,
[calendar.events.readonly](https://developers.google.com/workspace/calendar/api/auth) serves event
reads. Request `calendar.calendarlist.readonly` for calendar selection and `calendar.events`
separately for writes. Page
[events.list](https://developers.google.com/workspace/calendar/api/v3/reference/events/list) per
calendar using `nextPageToken`. Persist `nextSyncToken` after the final page and send as
`syncToken`. Compare `id`, `updated` and `status` including cancellations.
[410 resets the sync](https://developers.google.com/workspace/calendar/api/guides/sync).
[Quotas](https://developers.google.com/workspace/calendar/api/guides/quota) apply per minute by
project and user.

**Push.** [events.watch](https://developers.google.com/workspace/calendar/api/guides/push) signals
changes over HTTPS. Renew expiring channels and fetch the delta. L18 compares `X-Goog-Channel-Token`
in constant time, binds channel and resource IDs, and deduplicates `X-Goog-Message-Number` per
channel. This is a bearer check, without a body signature. Local check with synthetic labels A and B
accepts A only on channel A with token A and rejects its duplicate. Google describes exponential
backoff for 500/502/503/504 with its API client library.

**Not verified.** Exact retry horizon, simultaneous receiver limit, consent, superseded-token
handling and effective project quotas require controlled configuration. Sync retention is not
guaranteed. No signed webhook vector applies. No account, installation or callback was exercised.
This record alone cannot pass L16 AC 14.
