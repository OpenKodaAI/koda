# Docker setup

Enable MCP Toolkit in Docker Desktop. Review selected servers and permissions before launching the local gateway. Keep service credentials in Desktop.

[Vendor instructions](https://docs.docker.com/reference/cli/docker/mcp/gateway/run/) · [Evidence and open checks](../docker.md)

Review the connection methods in order. `none`.

## Permissions to review

- Read data (read). `list_containers`, `list_images`, `get_logs`
- Make changes (write). `restart_container`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
