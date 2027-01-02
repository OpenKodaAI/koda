# Hugging Face

Public documentation reviewed 2026-12-16 for L16.

[The Hub](https://huggingface.co/docs/hub/agents-mcp) lists `https://huggingface.co/mcp`. The [official server](https://github.com/huggingface/hf-mcp-server/blob/main/README.md) documents a Hugging Face token via `Authorization: Bearer`. Use a fine-grained token with minimal repository access. [Access token settings](https://huggingface.co/docs/hub/security-tokens) cover rotation, revocation and automatic expiry after a year without use.

**Events.** [Hub webhooks](https://huggingface.co/docs/hub/webhooks) optionally send a static `X-Webhook-Secret` and have a limit of 1,000 triggers per webhook per 24 hours. No REST credential, cursor or version is required by L18 for inbound events. A shared header does not establish support for the signed `standard` or `koda` preset.

**Host access (L16 §5.11).** A host copy requires rotation at the issuer and confirmation. Organization-level revocation leaves access to other resources intact. Rotate the underlying token to invalidate the host copy.

**Unverified.** No authenticated session or webhook delivery was used. Minimal MCP permissions, dynamic signing, replay protection, retry schedule, retention, MCP-specific rates and per-repository receiver count remain open.

## Sign-in review, 2027-01-02

**Browser sign-in.** The [issuer](https://huggingface.co/.well-known/oauth-authorization-server) registers a
client and gives it a secret. Koda asks for `openid profile read-mcp read-repos`, and for `inference-api` with
the write permission. The names are in the [OAuth guide](https://huggingface.co/docs/hub/oauth). The token
stays as the second way.
