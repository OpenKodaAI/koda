# Docker

2026-12-16 · M5 public documentation review · `docker`

**Local gateway.**
[docker mcp gateway run](https://docs.docker.com/reference/cli/docker/mcp/gateway/run/) defaults to
stdio, 1 CPU and 2 GB per MCP server. Resolve the binary and keep stdio. Enabling a localhost
network transport changes the authentication surface. Resource defaults do not cap vendor API calls.

**Disconnect.** Stop the owned child. Downstream authorizations managed by the
[Toolkit](https://docs.docker.com/ai/mcp-catalog-and-toolkit/toolkit/) require separate review in
Docker and at each service. The gateway itself needs no OAuth client on this path.

**Routing and events.** L16 keeps this local MCP on the desktop. There is no Koda OAuth refresh
family, REST token reuse or autonomous grant. L18 schedules a precheck. Webhook signatures, retries,
retention, hook counts and event cursors do not apply to that path.

**Not verified.** The installed plugin version, selected server profile, tool permissions and
downstream quotas depend on the user's setup. No account, installation or callback was exercised.
This record alone cannot pass L16 AC 14.
