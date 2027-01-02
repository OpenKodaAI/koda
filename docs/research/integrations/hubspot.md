# HubSpot

Public documentation reviewed 2026-12-16 for L16.

[HubSpot's MCP guide](https://developers.hubspot.com/docs/apps/developer-platform/build-apps/integrate-with-the-remote-hubspot-mcp-server) specifies `https://mcp.hubspot.com`, a custom MCP connector created in HubSpot and OAuth with PKCE. HubSpot directs unattended integrations to REST with a service key or app token. Do not infer webhook privileges from the MCP connector.

**Events.** [CRM search](https://developers.hubspot.com/docs/api-reference/search/guide) permits five requests per second per account. Track the object-specific modification field (`lastmodifieddate` for contacts), then page with `after`. [Delivery](https://developers.hubspot.com/blog/unlocking-the-power-of-webhooks-workflow-actions-in-hubspots-new-developer-platform) can retry ten times over 24 hours. For [v3 signatures](https://developers.hubspot.com/docs/apps/developer-platform/build-apps/authentication/request-validation), check `X-HubSpot-Request-Timestamp` within five minutes and compare `X-HubSpot-Signature-v3` with base64 HMAC-SHA256 of method, URI decoded per the vendor table, body and timestamp, keyed by the app secret.

**Synthetic signing test.** With 32 zero bytes as the HMAC key and exact UTF-8 input `POSThttps://127.0.0.1/{"source":"hubspot"}1700000000000`, the expected signature header value is `zj4w/shylna5H5Jae8iYRgsgjd2qpUTaJEAcDDyIHCc=`. This tests the signing calculation only. It does not validate delivery or replay checks.

**Host access (L16 §5.11).** Use manual revocation pending proof that two grants can coexist and that revoking the original refresh token after rotation invalidates only the host family.

**Published example, 2026-12-29.** The documented v3 example reproduces with `node:crypto`. See the [M7 check](verification.md#event-signatures-and-bridges-2026-12-29).

**Unverified.** No authenticated session or webhook delivery was used. App subscription version, MCP token reuse for CRM, retention, per-account hook quota, and loopback acceptance remain open.

## Sign-in review, 2027-01-02

**Redirects.** HubSpot takes `http:` only on `localhost`, so the redirects that Koda shows and sends use that
name.
