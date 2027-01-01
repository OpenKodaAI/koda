# Shopify

2026-12-16 · M5 public documentation review · `shopify`

**Native account.** Send [Admin GraphQL](https://shopify.dev/docs/api/admin-graphql/latest) requests
to `https://{shop}.myshopify.com/admin/api/{version}/graphql.json` with `X-Shopify-Access-Token` and
a supported pinned version. L16 allows a user-supplied token.
[Client credentials](https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens/client-credentials-grant)
for an app and store in the same organization yield a token lasting about 24 hours. Reissue it at
`/admin/oauth/access_token`. Never assume every custom-app token is permanent.

**Disconnect.** Delete local material. Rotate copies through the owner.
[App uninstall](https://shopify.dev/docs/api/admin-graphql/latest/mutations/appUninstall) affects
the whole installation, so it cannot isolate a host. No OAuth refresh family applies to client
credentials. No MCP reuse is needed.

**Events.** Use [read_orders](https://shopify.dev/docs/api/usage/access-scopes) for the default
60-day order window. Older records need additional `read_all_orders` access. Gate `read_products`,
`read_inventory`, `read_customers` and corresponding writes separately. Page
[orders](https://shopify.dev/docs/api/admin-graphql/latest/queries/orders) using `updated_at`
filters and `pageInfo.endCursor`. Compare `id` and `updatedAt` across overlapping windows.
[Query cost](https://shopify.dev/docs/api/usage/limits) varies by plan.

[webhookSubscriptionCreate](https://shopify.dev/docs/api/admin-graphql/latest/mutations/webhookSubscriptionCreate)
registers a topic.
[Classic HTTPS delivery](https://shopify.dev/docs/apps/build/webhooks/subscribe/https) uses
`X-Shopify-Hmac-Sha256` with base64 HMAC-SHA256 of raw bytes keyed by the app secret. Local vector
for 32 zero key bytes and UTF-8 `{}` gives `IvjuqQlACvmK3zaBqfMZI+9rf8ukq7VT2Sgjo+nVwl4=`. Use
`X-Shopify-Webhook-Id` per delivery and `X-Shopify-Event-Id` across subscriptions. Failures retry
eight times over four hours and can delete API-created subscriptions.

**Published example, 2026-12-29.** The example in Shopify's own JavaScript library test reproduces.
The documentation shows none. See the [M7
check](verification.md#event-signatures-and-bridges-2026-12-29).

**Not verified.** Actual store eligibility, installed API version, per-topic hook count, replay
retention, effective limits and live delivery remain open. No account, installation or callback was
exercised. This record alone cannot pass L16 AC 14.
