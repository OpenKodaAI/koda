# GitLab

2026-12-16 · M5 public documentation review · `gitlab`

**Native account.** Prefer glab reuse on demand, then
[device authorization](https://docs.gitlab.com/api/oauth2/) (generally available since 17.9), then
an [expiring PAT](https://docs.gitlab.com/user/profile/personal_access_tokens/). POST
`/oauth/authorize_device`, then `/oauth/token` on the selected instance.
[GET /api/v4/user](https://docs.gitlab.com/api/users/) returns `id` and `username`. L13 reads Git
trees at a selected ref over HTTPS or from a local clone. L20 §3.6 owns per-event keys across
polling and hooks. Never infer REST access from MCP sign-in.

**Scopes.** [Provider rules](https://docs.gitlab.com/integration/oauth_provider/) document a
two-hour access default and device support for fine-grained permissions in 19.7. Applications
declaring them receive only `granular`. Check the resulting permissions before enabling tools.
Application-level removal can affect all that user’s tokens for this app.

**Revocation.** Refresh invalidates both prior tokens. Respect `expires_in`. The documented
`/oauth/revoke` example includes a client secret. Keep host revocation manual via the instance’s
authorized applications until public-client revocation, superseded-token family invalidation and
sibling isolation are demonstrated. Rotate copied PATs separately and leave glab untouched.

Both [issues](https://docs.gitlab.com/api/issues/) and
[merge requests](https://docs.gitlab.com/api/merge_requests/) support inclusive `updated_after`
timestamps. Preserve ties by project and item.

**Events.** Poll issues and merge requests by `updated_at`.
[Project hooks](https://docs.gitlab.com/api/project_webhooks/) require management privileges and
support a test delivery. [GitLab.com](https://docs.gitlab.com/user/gitlab_com/) allows 100 hooks per
project and 50 per group and shares a delivery budget per top-level namespace (Free 500/min).
[Recent events](https://docs.gitlab.com/user/project/integrations/webhooks/) covers two days. Legacy
`X-Gitlab-Token` only supports constant-time equality. Deduplicate `X-Gitlab-Event-UUID` under L18.

Where supported, [signed delivery](https://docs.gitlab.com/user/project/integrations/webhooks/) uses
`webhook-signature` over `webhook-id.webhook-timestamp.rawBody` with HMAC-SHA256. Local encoding
vector with 32 zero key bytes and UTF-8 `evt.1700000000.{}` gives
`v1,yYcF61MdLLwFgfJXNpp+DmaGyb/O2o+ro0lLE7szofs=`.

**Published example, 2026-12-29.** The shared token has no signature. The signing token of 19.1
follows Standard Webhooks, whose example reproduces. See the [M7
check](verification.md#event-signatures-and-bridges-2026-12-29).

**Not verified.** Instance-specific hook counts, retry window, device refresh and independent host
grants remain open. The local vector is not a vendor delivery. No account, installation or callback
was exercised. This record alone cannot pass L16 AC 14.
