# Redis

2026-12-16 · M5 public documentation review · `redis`

**Local server.** The [Redis repository](https://github.com/redis/mcp-redis) documents
`redis-mcp-server`, Redis ACLs and `REDIS_URL` in its Azure examples.
[Package instructions](https://pypi.org/project/redis-mcp-server/) include uvx and `redis://` or TLS
`rediss://` URLs. L16 requires a pinned version. Keep credentials off argv. Restrict the user’s ACL
to permitted keys and commands.

**Disconnect.** Terminate the process and delete the local reference. Rotate the database credential
to invalidate copies. Connection and throughput limits depend on deployment.

**Routing and events.** L16 keeps this local MCP on the desktop. There is no Koda OAuth refresh
family, REST token reuse or autonomous grant. L18 schedules a precheck. Webhook signatures, retries,
retention, hook counts and event cursors do not apply to that path.

**Pin review.** The [registry observation](discovery.json) for
[PyPI](https://pypi.org/pypi/redis-mcp-server/json) matches the release catalogue
version 0.5.1. The projection contains no digest. On 2026-12-31
`scripts/check-integration-packages.ts` downloaded the archive, and its hash is that of the catalogue.
The job `integrations` repeats this every week.

**Not verified.** General URL-only environment configuration outside Azure, actual tools and effective ACLs require a controlled runtime. Do not fall back to a
credential-bearing command line. No account, installation or callback was exercised. This record
alone cannot pass L16 AC 14.
