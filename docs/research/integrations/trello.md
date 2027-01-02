# Trello

2026-12-16 · M5 public documentation review · `trello`

**Native authorization.**
[Authorize a Power-Up key](https://developer.atlassian.com/cloud/trello/guides/rest-api/authorization/)
with `read`, adding `write` separately. Use a user-owned key while a shared key is unavailable.
Request `30days` or `never` and collect the returned token through the secure form. A fragment never
reaches a loopback HTTP listener. The other documented callback uses postMessage. Neither
establishes the L16 query-and-state path.

**Disconnect.** Use
[DELETE /1/tokens/{token}](https://developer.atlassian.com/cloud/trello/rest/api-group-tokens/) on
api.trello.com. Never log this path. Revocation also affects exact host copies. No refresh family or
MCP reuse applies.

**Events.** Poll
[GET /1/boards/{id}/actions](https://developer.atlassian.com/cloud/trello/rest/api-group-boards/),
carry the latest action ID as `since` and page older results using `before`.
[Action queries](https://developer.atlassian.com/cloud/trello/guides/rest-api/api-introduction/) cap
at 1,000 results.
[Rate limits](https://developer.atlassian.com/cloud/trello/guides/rest-api/rate-limits/) include 300
requests/key and 100/token per ten seconds.

[Webhooks](https://developer.atlassian.com/cloud/trello/guides/rest-api/webhooks/) require HEAD 200
at registration. For BYO keys, verify `X-Trello-Webhook` with base64 HMAC-SHA1 over raw body
concatenated with the exact callback URL. Deduplicate `action.id`. Retries wait 30, 60 and 120
seconds. Local encoding vector with 32 zero key bytes and UTF-8 `{}https://localhost/` gives
`ACnDkeyOULTbWSASqFDgaVmSKvI=`.

**Published example, 2026-12-29.** The documentation shows code and no value. Trello has no vector
and polls (R4111). See the [M7 check](verification.md#event-signatures-and-bridges-2026-12-29).

**Not verified.** Exact hook count, action retention, permissions and signed delivery remain
untested. The synthetic URL was never contacted. No account, installation or callback was exercised.
This record alone cannot pass L16 AC 14.

## Sign-in review, 2027-01-02

**MCP server.** Atlassian runs [one for Trello](https://github.com/atlassian/trello-mcp-server) at
`https://mcp.trello.com/v1`, on every plan. Its
[metadata](https://mcp.trello.com/.well-known/oauth-protected-resource/v1) names the Atlassian issuer, which
registers public clients. So the browser is the first way now, and the key of one's own stays as the second
one. Koda had no key, so the way with a shared key is gone. The tool names come from the documentation of the
server, and nobody has listed them under a grant.
