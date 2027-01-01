# GitHub

2026-12-16 · M5 public documentation review · `github`

**Native account.** L16 prefers on-demand gh reuse, then a registered OAuth App with
[device flow](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps),
then a fine-grained PAT. POST to github.com at `/login/device/code` and poll
`/login/oauth/access_token` respecting `interval` and `slow_down`. Check
[GET /user](https://docs.github.com/en/rest/users/users) on api.github.com for `id` and `login`. L13
reads Git trees at a selected ref over HTTPS or from a local clone. L20 §3.6 owns per-event keys
across polling and hooks. Never infer REST access from MCP sign-in.

**Disconnect.** Leave CLI credentials alone. The
[app token endpoint](https://docs.github.com/en/rest/apps/oauth-applications) requires the app
secret. Use manual [app removal](https://github.com/settings/applications) or
[PAT rotation](https://github.com/settings/tokens), including autonomous copies. Device OAuth App
tokens have no refresh family here.
[PAT expiry and one year of inactivity](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/token-expiration-and-revocation)
contradict unconditional permanence.

Use [issue listing](https://docs.github.com/en/rest/issues/issues) with `since` to find changed
items. Hydrate [pull request details](https://docs.github.com/en/rest/pulls/pulls) where a head SHA
is needed.

**Events.** Poll issues and pull requests by `updated_at`, preserving head SHA.
[Hook management](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps)
needs more than read access (`write:repo_hook` for creation and ping, `admin:repo_hook` for
deletion). [Ping](https://docs.github.com/en/rest/repos/webhooks) tests delivery.
[20 hooks per repository event](https://docs.github.com/en/webhooks/types-of-webhooks),
[5,000 ordinary authenticated REST requests/hour](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api),
[three days of delivery logs](https://docs.github.com/en/webhooks/testing-and-troubleshooting-webhooks/viewing-webhook-deliveries),
[no automatic redelivery](https://docs.github.com/en/webhooks/using-webhooks/handling-failed-webhook-deliveries).

[HMAC-SHA256](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries)
covers raw bytes in `X-Hub-Signature-256`. Deduplicate `X-GitHub-Delivery`. Local vector with 32
zero bytes as key and UTF-8 `{}` as body gives
`sha256=22f8eea909400af98adf3681a9f31923ef6b7fcba4abb553d92823a3e9d5c25e`. This checks encoding
only.

**Published example, 2026-12-29.** GitHub's documented example reproduces.
See the [M7 check](verification.md#event-signatures-and-bridges-2026-12-29).

**Not verified.** App registration, GHES feature support, exact granted permissions and independent
host revocation require controlled accounts. No account, installation or callback was exercised.
This record alone cannot pass L16 AC 14.
