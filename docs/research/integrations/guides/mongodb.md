# MongoDB setup

Use a read-only database role and a connection string in the secure form. Review the read-only launch flag and environment slot before approval. Never pass credentials as arguments.

[Vendor instructions](https://github.com/mongodb-js/mongodb-mcp-server) · [Evidence and open checks](../mongodb.md)

Review the connection methods in order. `connection-string`.

On 2026-12-16 the [archive](https://registry.npmjs.org/mongodb-mcp-server/-/mongodb-mcp-server-3.6.0.tgz) matched the registry digest. 39423 bytes, `sha512-2V/Vziicf/Vg7C1I3GCtpJ0k6GQFay4QkzU4NqFfM1B4Qhz4n+Rs8S7MEVYUCbW7TKfBeYoU4jDo1Mg88Kvrrg==`. Installation and authenticated use remain unverified.

## Permissions to review

- Read data (read). `list-databases`, `list-collections`, `find`, `count`, `collection-schema`
- Make changes (write). `insert-many`, `update-many`, `delete-many`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
