# Supabase

Public documentation reviewed 2026-12-16 for L16.

[Supabase MCP](https://supabase.com/docs/guides/getting-started/mcp) defaults to dynamic registration at `https://mcp.supabase.com/mcp`. Supply `read_only=true` and, where possible, `project_ref` to narrow the target. The guide also describes manual PAT authentication. Confirm granted privileges separately from URL options.

**Events.** [Database webhooks](https://supabase.com/docs/guides/database/webhooks) emit row changes through HTTP with configurable headers. Static custom headers alone cannot provide L18 body signatures. No separate API token or polling cursor is needed for that inbound design. Do not send a project key as a webhook verifier.

**Host access (L16 §5.11).** Keep OAuth host revocation manual until concurrent grants and revocation of only the rotated host family via its original token are proven. Rotate copied keys at the issuer.

**Unverified.** No authenticated session or webhook delivery was used. No database or function was modified. Read-only coverage, dynamic signing, replay protection, retries, retention, rate limits and per-table receiver capacity remain open.

## Sign-in review, 2027-01-02

**Registration.** The issuer registers a client only with a secret. Koda keeps it in the vault, so the
browser sign-in needs nothing from the person.
