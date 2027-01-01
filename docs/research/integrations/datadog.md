# Datadog

Public documentation reviewed 2026-12-16 for L16.

[Datadog setup](https://docs.datadoghq.com/mcp_server/setup/) lists `https://mcp.<site>/v1/mcp`. Allow only `datadoghq.com`, `us3.datadoghq.com`, `us5.datadoghq.com`, `datadoghq.eu`, `ap1.datadoghq.com`, `ap2.datadoghq.com` and `uk1.datadoghq.com` for these sites. Prefer a scoped PAT or service account token as Bearer. Legacy configurations use `dd-api-key` and `dd-application-key` with hyphens.

**Events.** [Custom headers](https://docs.datadoghq.com/api/latest/webhooks-integration/create-a-webhooks-integration/) allow a fixed shared value. This does not prove L18 body signing. [Delivery](https://docs.datadoghq.com/integrations/webhooks/) has a 15-second timeout, five retries for missed connections and restricted error retry conditions. L18 defines no poll cursor or vendor version here.

**Host access (L16 §5.11).** A host copy requires rotation at the issuer and confirmation. [Datadog PATs](https://docs.datadoghq.com/account_management/personal-access-tokens/) have mandatory expiry and support manual revocation from token details.

**Unverified.** No authenticated session or webhook delivery was used. No API token reuse is required for inbound events. Dynamic signature, replay protection, retry window, retention, rate limits and receiver quota remain unconfirmed.
