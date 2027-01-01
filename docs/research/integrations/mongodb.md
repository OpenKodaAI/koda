# MongoDB

2026-12-16 · M5 public documentation review · `mongodb`

**Local server.** The [MongoDB maintained server](https://github.com/mongodb-js/mongodb-mcp-server)
documents the npm package `mongodb-mcp-server`, `MDB_MCP_CONNECTION_STRING` and `--readOnly`. Supply
only that connection setting from the vault, never through argv. Keep the flag for read grants and
restrict the database role independently. L16 requires exact package version and integrity before
execution.

**Disconnect.** Stop the process and clear the local reference. Rotate the database credential at
its source to invalidate copies. Connection and query limits depend on the target deployment.

**Routing and events.** L16 keeps this local MCP on the desktop. There is no Koda OAuth refresh
family, REST token reuse or autonomous grant. L18 schedules a precheck. Webhook signatures, retries,
retention, hook counts and event cursors do not apply to that path.

**Pin review.** The [registry observation](discovery.json) for
[npm](https://registry.npmjs.org/mongodb-mcp-server/latest) matches the release
catalogue version 3.6.0. The projection contains no digest. On 2026-12-31
`scripts/check-integration-packages.ts` downloaded the archive, and its hash is that of the catalogue.
The job `integrations` repeats this every week.

**Not verified.** No package was installed. Database permissions, tool manifest and
effective server limits remain open. No account, installation or callback was exercised. This record
alone cannot pass L16 AC 14.
