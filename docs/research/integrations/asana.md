# Asana

Public documentation reviewed 2026-12-16 for L16.

[Asana MCP](https://developers.asana.com/docs/using-asanas-mcp-server) uses `https://mcp.asana.com/v2/mcp`. [Integration instructions](https://developers.asana.com/docs/integrating-with-asanas-mcp-server) require a pre-registered MCP app, OAuth with PKCE S256 and an exact redirect. Access tokens last one hour. MCP tokens are restricted to MCP. L18 therefore needs a separate standard API credential.

**Events.** [Resource events](https://developers.asana.com/reference/getevents) use `sync`, up to 100 events per token, and HTTP 412 for initial or expired cursors. Reconcile gaps before resuming. [Rates](https://developers.asana.com/docs/rate-limits) are 150 requests per minute on free domains or 1,500 on paid domains per authorization. [Webhooks](https://developers.asana.com/docs/webhooks-guide) echo `X-Hook-Secret` during setup, then verify `X-Hook-Signature` as body HMAC-SHA256. Delivery can retry for 24 hours. The 1,000 per-resource limit includes event streams. Each token permits 10,000 hooks.

**Synthetic signing test.** With 32 zero bytes as the HMAC key and exact UTF-8 input `{"source":"asana"}`, the expected hex digest is `23dde4371e4591daf7e71cf8507ded6e0b5779203165e08c8870f43633902699`. This tests the signing calculation only. It does not validate delivery or replay checks.

**Host access (L16 §5.11).** Use manual revocation pending proof that two grants can coexist and that revoking the original refresh token after rotation invalidates only the host family.

**Published example, 2026-12-29.** The published secret and the published signature do not belong together. Asana has no vector and polls (R4111). See the [M7 check](verification.md#event-signatures-and-bridges-2026-12-29).

**Unverified.** No authenticated session or webhook delivery was used. Loopback acceptance, actual event retention, modification times, vendor signature vector and two independent receivers remain open.
