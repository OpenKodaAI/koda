# Intercom

Public documentation reviewed 2026-12-16 for L16.

The [MCP guide](https://developers.intercom.com/docs/guides/mcp) describes US workspaces, OAuth or Bearer API token at `https://mcp.intercom.com/mcp`. Keep the L16 EU and AU native paths separate. This guide alone cannot establish their current regional availability.

**Events.** Use a separately authorized app for [conversation search](https://developers.intercom.com/docs/references/rest-api/api.intercom.io/conversations/searchconversations) by `updated_at` (Unix time). It defaults to newest first, so finish paging before advancing the watermark. [Webhook reference 2.14](https://developers.intercom.com/docs/references/2.14/webhooks/webhook-models) describes `X-Hub-Signature` with `sha1=` and HMAC-SHA1 over the body. For ordinary errors expect a retry after a minute, with failure after the second retry. HTTP 429 can delay delivery up to two hours.

**Synthetic signing test.** With 32 zero bytes as the HMAC key and exact UTF-8 input `{"source":"intercom"}`, the expected signature header value is `sha1=b29f55615d502d3e4295305d4b8702559579767e`. This tests the signing calculation only. It does not validate delivery or replay checks.

**Host access (L16 §5.11).** Keep OAuth host revocation manual until concurrent grants and revocation of only the rotated host family via its original token are proven. For private apps, rotate the token in [Developer Hub](https://developers.intercom.com/docs/build-an-integration/learn-more/authentication/installing-uninstalling-apps) under Test and Publish for that workspace.

**Published example, 2026-12-29.** The reference shows a signature without its key. Intercom has no vector and polls (R4111). See the [M7 check](verification.md#event-signatures-and-bridges-2026-12-29).

**Unverified.** No authenticated session or webhook delivery was used. The configured API version, regional access, MCP OAuth reuse, retention, rate limits, vendor signature vector and simultaneous subscriptions require confirmation.

## Sign-in review, 2027-01-02

**Regions.** The European server is at `https://mcp.eu.intercom.com/mcp` with an issuer of its own, and it
registers public clients. Australia has none. An own OAuth app is no way for a desktop app, because Intercom
[takes only `https:` redirects](https://developers.intercom.com/docs/build-an-integration/learn-more/authentication/setting-up-oauth).
The access token works in every region.
