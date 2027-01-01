# YouTube

2026-12-16 · M5 public documentation review · `youtube`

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

**Read and publish.** [Data API v3](https://developers.google.com/youtube/v3/getting-started) uses
`www.googleapis.com/youtube/v3`. An API key covers public reads only. Restrict and rotate copies in
[Cloud credentials](https://console.cloud.google.com/apis/credentials). Use `youtube.readonly` for
authorized reads.
[captions.download](https://developers.google.com/youtube/v3/docs/captions/download) requires
caption edit permission and an eligible scope such as `youtube.force-ssl`. Koda further limits
caption retrieval to owned content.
[videos.update](https://developers.google.com/youtube/v3/docs/videos/update) also needs a
write-capable scope, independent of caption access.

**Events.** Poll [channels.list](https://developers.google.com/youtube/v3/docs/channels) for
`contentDetails.relatedPlaylists.uploads`, then
[playlistItems.list](https://developers.google.com/youtube/v3/docs/playlistItems/list) by
`playlistId`, up to 50 per page, following `nextPageToken`.
[snippet.publishedAt](https://developers.google.com/youtube/v3/docs/playlistItems) dates playlist
inclusion. Preserve ties by `snippet.resourceId.videoId`. `contentDetails.videoPublishedAt` is
separate. [Default daily limits](https://developers.google.com/youtube/v3/determine_quota_cost)
include 100 search calls and 10,000 combined units for ordinary endpoints excluding search and video
inserts. No webhook or MCP reuse is required for this path.

**Not verified.** Polling has no demonstrated replay guarantee for removed entries. Project quotas,
grant isolation in practice, superseded-token treatment and upload permissions were not tested. No
account, installation or callback was exercised. This record alone cannot pass L16 AC 14.
