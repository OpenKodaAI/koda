# 0147. Keep PostgreSQL authorization and transport separate

## Context

A connection string authorizes one endpoint. Approval applies to a particular
operation on that account. Identity checks, pooled sessions and server work can
outlive the decision that allowed them. The HTTP clients cannot transport SQL.

## Decision

The accounts service parses the Secure Form, verifies the database identity and
signs transport settings with the vault reference when it adopts the credential.
Only the account context can supply those settings and authorize work. The
PostgreSQL connector in integrations parses the statement and owns operation
schemas, classes and result shaping. The dedicated provider-net adapter pins one
address, verifies TLS against the original host and owns a serialized client
per account. A fresh identity probe always authenticates again. See
[extended queries](https://www.postgresql.org/docs/15/protocol-flow.html),
[transaction modes](https://www.postgresql.org/docs/15/sql-set-transaction.html)
and [session cleanup](https://www.postgresql.org/docs/15/sql-discard.html).

## Consequences

Read transactions roll back, then discard session state outside the transaction.
A write commits once after rechecking authority. Close the connection after any
write, failure or cancellation. A disconnected client cannot establish the
outcome of an outstanding commit. A database timeout limits server work after a
disconnect. Output limits include JSON encoding. A read
stops at the limit and reports an unknown total, while a write is drained (R4072). A frame over 8 MiB on the authenticated stream causes
a typed failure before the driver can buffer its body. The result size limit does not bound memory allocated by
PostgreSQL itself or prevent an expensive plan.

The Linux acceptance test is opt-in. Run only inside a fresh isolated namespace
with no access to other databases. Use a disposable PostgreSQL 15 cluster on
127.0.0.1 port 5432, database postgres, trust for the fixture owner and a login
called reader. Create an empty t(n integer) table and a SQL function f() that
inserts one row into t. Grant reader only SELECT on t. Configure TLS using a
temporary self-signed certificate at /tmp/data/server.crt naming localhost
only. Start with an empty server log at /tmp/koda-pg.log and log_statement
set to all. Set KODA_ISOLATED_POSTGRES=1 for the node Vitest project targeting
src/core/integrations/postgres/isolated.test.ts. The test commits one fixture
row. Always discard the namespace after the run.

A private Linux namespace can supply the test cluster on a host without
a container engine. Isolate the network, use a temporary filesystem and
allow access only to the fixture files and local PostgreSQL binaries.

For the agent scenario (R3301), create another empty cluster using the same
recipe in a new namespace. Run the node Vitest project against
`src/core/api/compose/m6-postgres.test.ts` with
`KODA_ISOLATED_AGENT_POSTGRES=1` and
`NODE_EXTRA_CA_CERTS=/tmp/data/server.crt` for that process only. Use one
worker. The test reads the log at the server boundary while a local agent
performs each query through the desktop Core. It also checks the recorded
tool outcomes and the model's response data. Keep the two processes separate
so the first one still exercises the untrusted-certificate case.

## Alternatives considered

Using driver URI defaults could change the host or weaken verification. A shared
pool could reuse a role after credential replacement. A plain transaction cannot
refuse modifying SQL before dispatch. Reading all rows at once duplicates the
entire result in Core memory.
