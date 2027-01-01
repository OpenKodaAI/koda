# Stripe

Public documentation reviewed 2026-12-16 for L16.

[Stripe MCP](https://docs.stripe.com/mcp) at `https://mcp.stripe.com` recommends OAuth, with reauthorization after 14 days, or an agent API key as Bearer. Stripe announces January 11, 2027 as the cutoff for non-agent restricted keys and full-access secret keys. The L16 restricted-key path needs this distinction.

**Events.** Use an API key scoped to Events read. [List events](https://docs.stripe.com/api/events/list) retains 30 days, with `ending_before` and event IDs for pagination and deduplication. [Limits](https://docs.stripe.com/rate-limits) default to 25 requests per second per endpoint, within the account budget. [Webhooks](https://docs.stripe.com/webhooks) put `t` and `v1` in `Stripe-Signature`. Verify HMAC-SHA256 of timestamp, period and original body with the endpoint secret. Live retries last up to three days. Sandbox retries occur three times over several hours.

**Synthetic signing test.** With 32 zero bytes as the HMAC key and exact UTF-8 input `1700000000.{"source":"stripe"}`, the expected signature header value is `t=1700000000,v1=10cb8d324f9a4ecbf75fe5c0d923ed68e3d79ebc0611b28ab6fa79da35815446`. This tests the signing calculation only. It does not validate delivery or replay checks.

**Host access (L16 §5.11).** Keep OAuth host revocation manual until concurrent grants and revocation of only the rotated host family via its original token are proven. Use the Dashboard [API keys page](https://docs.stripe.com/keys) to rotate or expire a key.

**Published example, 2026-12-29.** The signing example in Stripe's own .NET library test reproduces with `node:crypto`. Stripe's documentation shows no complete one. See the [M7 check](verification.md#event-signatures-and-bridges-2026-12-29).

**Unverified.** No authenticated session or webhook delivery was used. Agent-key permissions for event intake and endpoint management, OAuth token reuse, and destination count remain open.
