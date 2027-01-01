# Airtable setup

Select bases at consent. Alternatively create a PAT restricted to the selected bases and record reads. Grant record writes and webhook management separately.

[Vendor instructions](https://support.airtable.com/articles/9897799762-Using-the-Airtable-MCP-server) · [Evidence and open checks](../airtable.md)

Review the connection methods in order. `oauth-mcp`, `token` (Authorization).

## Permissions to review

- Read data (read). `list_bases`, `list_records`, `get_record`
- Make changes (write). `create_record`, `update_records`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
