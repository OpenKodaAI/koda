# Postgres setup

Choose a restricted database role. Use verify-full for remote hosts. Weaker TLS requires explicit consent. Keep writes disabled. LISTEN notifications do not survive a disconnect.

[Vendor instructions](https://www.postgresql.org/docs/current/libpq-ssl.html) · [Evidence and open checks](../postgres.md)

Review the connection methods in order. `connection-string`.

## Permissions to review

- Run read queries (read). `list_schemas`, `list_tables`, `describe_table`, `query`, `explain`
- Write data (write). `execute`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
