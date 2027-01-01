# Figma

2026-12-16 · M5 public documentation review · `figma`

**Desktop MCP.** Enable the
[desktop server](https://developers.figma.com/docs/figma-mcp-server/local-server-installation/) in
Figma and connect to `http://127.0.0.1:3845/mcp`. L16 selects a single local account with no Koda
token. Disconnect the client locally. Disable the server in Figma to stop serving other clients.

[Tool quotas](https://developers.figma.com/docs/figma-mcp-server/rate-limits-access/) depend on seat
and plan. View and Collab seats have up to 20 calls/month. Read actual throttling responses before
retrying.

**Routing and events.** L16 keeps this local MCP on the desktop. There is no Koda OAuth refresh
family, REST token reuse or autonomous grant. L18 schedules a precheck. Webhook signatures, retries,
retention, hook counts and event cursors do not apply to that path.

**Not verified.** No desktop handshake or tools/list was captured. Eligibility, anonymous loopback
access and the user's effective quota require the desktop application. No account, installation or
callback was exercised. This record alone cannot pass L16 AC 14.
