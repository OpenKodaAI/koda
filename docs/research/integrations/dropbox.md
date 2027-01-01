# Dropbox

2026-12-16 · M5 public documentation review · `dropbox`

**Native authorization.** [OAuth code flow](https://developers.dropbox.com/oauth-guide) with PKCE
and `token_access_type=offline` supports a public app or BYO client. Respect response expiry.
[Token revocation](https://dropbox-sdk-python.readthedocs.io/en/latest/api/dropbox.html#dropbox.dropbox.Dropbox.auth_token_revoke)
via POST `/2/auth/token/revoke` uses the access token and invalidates its associated refresh token
and access tokens derived from it. This does not establish RFC 7009 behavior for an old refresh
token. Keep host removal [manual](https://www.dropbox.com/account/connected_apps).

**Identity.** Both client configurations include `account_info.read` for the
[Dropbox SDK current-account request](https://github.com/dropbox/dropbox-sdk-js/blob/main/lib/routes.js).
Read the account identifier before choosing between a new account and a reconnect.

**L13 reads.** Request `files.metadata.read` and `files.content.read`. Use
[recursive listing](https://developers.dropbox.com/dbx-file-access-guide) on
`api.dropboxapi.com/2/files/list_folder` with `path`, `recursive` and `include_deleted`. Parse
`entries[]` with discriminator `.tag`, `id`, `name`, `path_lower`, `rev`, `size`, `server_modified`
and `content_hash` where present. Download by ID via `content.dropboxapi.com/2/files/download`
within Koda's 25 MiB limit. Treat deletions as path records, which may lack a revision.

**Events.** Follow [list_folder/continue](https://developers.dropbox.com/detecting-changes-guide)
while `has_more`, advancing `cursor` even on empty pages. On 409 reset enumerate again.
[The API specification](https://github.com/dropbox/dropbox-api-spec/blob/main/files.stone) assigns
`/2/files/list_folder/longpoll` to the separate `notify` host, without authorization. Confirm
`notify.dropboxapi.com` in the allow-list before use. Honor `backoff` and
[429 handling](https://developers.dropbox.com/error-handling-guide).

[BYO webhooks](https://www.dropbox.com/developers/reference/webhooks) echo the challenge, then
validate `X-Dropbox-Signature` as hex HMAC-SHA256 over raw bytes with the app secret. Local vector
for 32 zero key bytes and UTF-8 `{}` gives
`22f8eea909400af98adf3681a9f31923ef6b7fcba4abb553d92823a3e9d5c25e`. Notifications identify accounts,
so replay the cursor and deduplicate path/revision. Failed deliveries retry for about ten minutes.

**Published example, 2026-12-29.** The documentation shows code and no value. Dropbox has no vector
and polls (R4111). See the [M7 check](verification.md#event-signatures-and-bridges-2026-12-29).

**Not verified.** Hosted MCP registration or REST reuse, sibling grant isolation, fixed cursor
lifetime, second webhook URI, exact quotas and long-poll latency are unproven. No vendor vector was
executed. No account, installation or callback was exercised. This record alone cannot pass L16
AC 14.
