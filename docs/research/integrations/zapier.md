# Zapier

Public documentation reviewed 2026-12-16 for L16.

[Zapier MCP](https://zapier.com/mcp) publishes `https://mcp.zapier.com/api/v1/connect` with OAuth. Users configure tools on [their server](https://help.zapier.com/hc/en-us/articles/48308034391821-What-is-Zapier-MCP). A public OAuth endpoint gives no assurance that an individual legacy URL is safe to display. Keep any credential-bearing URL in the vault.

**Events.** [Webhooks by Zapier](https://help.zapier.com/hc/en-us/articles/51051555581581-How-webhooks-work-in-Zapier) allows headers on outgoing actions. This does not establish a dynamic timestamp or body signature. The inbound L18 design needs no REST credential, poll cursor or item version.

**Host access (L16 §5.11).** Keep OAuth host revocation manual until concurrent grants and revocation of only the rotated host family via its original token are proven. Rotate copied keys at the issuer.

**Unverified.** No authenticated session or webhook delivery was used. Legacy secret URL generation and rotation, OAuth registration, dynamic signing, replay protection, retries, retention, rate limits and multiple receivers remain open.
