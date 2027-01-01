# Zoom

2026-12-16 · M5 public documentation review · `zoom`

**Authorization.**
[Zoom MCP](https://developers.zoom.us/docs/mcp/servers/connect-to-zoom-mcp-servers/) explicitly
requires manual registration and excludes DCR and CIMD. For `api.zoom.us/v2`,
[OAuth](https://developers.zoom.us/docs/integrations/oauth/) supports a user-registered public
client with PKCE and no client secret. Keep the confidential flow distinct.
[Account S2S](https://developers.zoom.us/docs/internal-apps/s2s-oauth/) uses the account credentials
grant at `zoom.us/oauth/token` and reissues one-hour tokens.

**Identity.** [Get a user](https://developers.zoom.us/docs/api/users/) with the
`me` alias requires `user:read:user` for a user-authorized app. Server-to-Server
access represents an account. Check the account grant with a one-row list of
users using the corresponding administrative permission. Keep the account
identifier independent of which user appears first.

**Optional reads.** [Meeting detail and transcript endpoints](https://developers.zoom.us/docs/api/meetings/)
require `meeting:read:meeting` and `cloud_recording:read:meeting_transcript`.
A recording URL that also requires forwarding a bearer credential remains
unavailable. Never include a recording link in tool output.

**Disconnect.** POST `https://zoom.us/oauth/revoke` with an access token under the applicable client
rules. Do not infer support for an initial, superseded refresh token. Keep host revocation manual
and rotate S2S credentials through the [Marketplace](https://marketplace.zoom.us/).

**Events.** Poll [user meetings and recordings](https://developers.zoom.us/docs/api/meetings/) at
`/users/{userId}/meetings` and `/users/{userId}/recordings` with `meeting:read:list_meetings` and
`cloud_recording:read:list_user_recordings` respectively. Follow `next_page_token` within date
windows and reconcile by meeting UUID and event type.
[Rates](https://developers.zoom.us/docs/api/rate-limits/) vary by plan and operation class.

[Webhooks](https://developers.zoom.us/docs/api/webhooks/) allow 20 subscriptions per app.
Revalidation occurs every 72 hours. Answer `endpoint.url_validation` with `plainToken` and its hex
HMAC-SHA256 `encryptedToken`. Verify `x-zm-signature` over `v0:{x-zm-request-timestamp}:{rawBody}`
and enforce freshness. Local vector with 32 zero key bytes and UTF-8 `v0:1700000000:{}` gives
`v0=e2fdcc4e9aaf4a3ef79dec780c468da77190c1816bf6870bb9e55cc91d3fd88e`. Eligible failures retry after
successive waits of 5, 20 and 60 minutes. Redirects and 4xx are excluded.

**Published example, 2026-12-29.** The documented signature is malformed and the URL validation pair
lacks its key. Zoom has no vector and polls (R4111). See the [M7
check](verification.md#event-signatures-and-bridges-2026-12-29).

**Not verified.** MCP token reuse against REST, historical retention, sibling grant independence,
actual callback validation and eligibility for public-client registration remain untested. No
account, installation or callback was exercised. This record alone cannot pass L16 AC 14.
