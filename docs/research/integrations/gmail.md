# Gmail

2026-12-16 · M5 public documentation review · `gmail`

[Workspace MCP](https://developers.google.com/workspace/guides/configure-mcp-servers) at
`https://gmailmcp.googleapis.com/mcp/v1` requires a configured client. Google states it does not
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

**Reads.** On `gmail.googleapis.com/gmail/v1/users/me`,
[profile](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users/getProfile)
identifies the mailbox by `emailAddress`. Use
[gmail.readonly](https://developers.google.com/workspace/gmail/api/auth/scopes) for threads,
messages, labels and history. Request `gmail.modify` separately for labels and archive, `gmail.send`
for sending. Check
[quota units per user and project](https://developers.google.com/workspace/gmail/api/reference/quota)
before polling.

**Events.** [users.watch](https://developers.google.com/workspace/gmail/api/guides/push) needs the
Gmail publisher on a Pub/Sub topic and renewal within seven days. Above one notification/second/user
updates can drop. Validate
[authenticated push](https://cloud.google.com/pubsub/docs/authenticate-push-subscriptions) via the
Authorization bearer JWT signature, audience, expiry and verified service-account email. Deduplicate
`message.messageId`, decode `data` and reconcile
[history.list](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.history/list)
from the previous `startHistoryId`. Page to completion before advancing `historyId`. Use Gmail
message IDs for business events.
[404 requires full sync](https://developers.google.com/workspace/gmail/api/guides/sync).
[Unacknowledged Pub/Sub messages](https://docs.cloud.google.com/pubsub/quotas) default to seven days
of retention.

**Published example, 2026-12-29.** The documented push token decodes to the documented claims. It
expired in 2019 and the page names no public key, so the signature was not checked. Gmail polls
(R4111). See the [M7 check](verification.md#event-signatures-and-bridges-2026-12-29).

**Not verified.** Exact retry horizon, simultaneous receiver limit, consent, superseded-token
handling and effective project quotas require controlled configuration. No signed JWT fixture was
obtained. Keep push gated. No account, installation or callback was exercised. This record alone
cannot pass L16 AC 14.
