# Redis setup

Limit the ACL to permitted keys and commands. Use rediss where available. Confirm REDIS_URL support in the target runtime before launch. Never pass the URL as an argument.

[Vendor instructions](https://github.com/redis/mcp-redis) · [Evidence and open checks](../redis.md)

Review the connection methods in order. `connection-string`.

On 2026-12-16 the [archive](https://files.pythonhosted.org/packages/d6/e7/7c7c375285e480d693d240c4adc92012f8dabdfcaf0b09f5e1e385dec383/redis_mcp_server-0.5.1-py3-none-any.whl) matched the registry digest. 36716 bytes, `sha256:335d9089d4c87a055b362effa7fd718334ccd88b2545d93c4ed9bc2b738b3ed8`. Installation and authenticated use remain unverified.

## Permissions to review

- Read data (read). `get`, `hget`, `lrange`, `scan`
- Make changes (write). `set`, `hset`, `del`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
