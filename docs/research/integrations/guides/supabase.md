# Supabase setup

Start with read_only=true and a project reference. Confirm public-client compatibility or use a scoped PAT. Review migrations and SQL separately before enabling writes.

[Vendor instructions](https://supabase.com/docs/guides/getting-started/mcp) · [Evidence and open checks](../supabase.md)

Review the connection methods in order. `oauth-mcp`, `token` (Authorization).

## Permissions to review

- Read data (read). `list_tables`, `get_logs`, `list_migrations`
- Make changes (write). `execute_sql`, `apply_migration`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
