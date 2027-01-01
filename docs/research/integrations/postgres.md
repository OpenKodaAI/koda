# PostgreSQL

2026-12-16 · M5 public documentation review · `postgres`

**Native wire connection.** Use the selected database role and host.
[verify-full](https://www.postgresql.org/docs/current/libpq-ssl.html) verifies trust and hostname.
L16 explicitly treats loopback separately. Close sessions and clear the local connection string on
disconnect. An administrator can
[rotate the password or set VALID UNTIL](https://www.postgresql.org/docs/current/sql-alterrole.html).
No MCP token or OAuth family applies. Host copies require separate rotation.

**Queries.** The [extended protocol](https://www.postgresql.org/docs/current/protocol-flow.html)
accepts one statement per Parse. L16 also requires local parse checks, statement timeout and
[read-only transactions](https://www.postgresql.org/docs/current/sql-set-transaction.html).
Read-only mode alone does not enforce the complete tool policy. Grant writes separately.

**Events.** [LISTEN](https://www.postgresql.org/docs/current/sql-listen.html) takes effect at
commit. Take the initial snapshot afterwards.
[NOTIFY](https://www.postgresql.org/docs/current/sql-notify.html) delivers to active listeners, may
fold identical notifications in one transaction and defaults to a payload shorter than 8,000 bytes.
L16 uses channel, payload digest, backend PID and local receipt sequence. There is no durable cursor
or offline replay. Offer a scheduled precheck. Hook signatures and counts do not apply.

**Not verified.** Deployment limits, actual TLS verification, driver behavior and SQL rejection
tests require an isolated database and the native adapter. No account, installation or callback was
exercised. This record alone cannot pass L16 AC 14.
