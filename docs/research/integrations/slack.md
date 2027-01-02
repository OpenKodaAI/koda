# Slack

Public documentation reviewed 2026-12-16 for L16.

[Slack MCP](https://docs.slack.dev/ai/slack-mcp-server/) at `https://mcp.slack.com/mcp` admits internal and Marketplace apps. It documents confidential OAuth with a client ID and secret, user scopes and method-specific limits. A pasted user token alone still needs a compatibility check. [auth.revoke](https://docs.slack.dev/reference/methods/auth.revoke/) revokes the supplied token.

**Events.** [History](https://docs.slack.dev/reference/methods/conversations.history/) takes a Web API user token with the relevant history scope and an `oldest` timestamp per channel. Internal apps keep Tier 3 history limits (50+ calls per minute). [Events API](https://docs.slack.dev/apis/events-api/) expects acknowledgement within three seconds and retries three times. [app_mention](https://docs.slack.dev/reference/events/app_mention/) targets an installed bot user. Handle mentions of a person separately. Deduplicate `event_id`. [Slack's signed example](https://docs.slack.dev/authentication/verifying-requests-from-slack/) uses HMAC-SHA256 over `v0:timestamp:raw-body`, `X-Slack-Signature` with `v0=` and a five-minute window on `X-Slack-Request-Timestamp`.

**Synthetic signing test.** With 32 zero bytes as the HMAC key and exact UTF-8 input `v0:1700000000:{"source":"slack"}`, the expected signature header value is `v0=e4ad3d498e1231283c556c62bcc5667d52dcaafd6281894c3cd19e822d68fdb0`. This tests the signing calculation only. It does not validate delivery or replay checks.

**Host access (L16 §5.11).** Keep OAuth host revocation manual until concurrent grants and revocation of only the rotated host family via its original token are proven. Rotate copied keys at the issuer.

**Published example, 2026-12-29.** Slack's documented signing example reproduces with `node:crypto`. See the [M7 check](verification.md#event-signatures-and-bridges-2026-12-29).

**Unverified.** No authenticated session or webhook delivery was used. Workspace retention, multi-receiver support, mention coverage, token rotation settings and successful app installation were not tested.

## Sign-in review, 2027-01-02

**PKCE.** With [PKCE on](https://docs.slack.dev/authentication/using-pkce/) Slack takes `http://localhost` as
the redirect of a desktop app and asks for no secret. An app cannot turn PKCE off again. The manifest turns it
on and has the three redirects.
