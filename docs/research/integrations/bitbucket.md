# Bitbucket Cloud

2026-12-16 · M5 public documentation review · `bitbucket`

**MCP candidate.**
[Atlassian documents Bitbucket access](https://support.atlassian.com/bitbucket-cloud/docs/connect-your-ai-coding-tools-to-bitbucket-cloud)
on `https://mcp.atlassian.com/v2/mcp`, including repository discovery. Check this version separately
from the L16 Jira endpoint. Keep the native path for Git and any uncovered forge operations.

**Native account.**
[OAuth consumer](https://support.atlassian.com/bitbucket-cloud/docs/use-oauth-on-bitbucket-cloud/)
authorization uses bitbucket.org/site/oauth2/authorize and `/site/oauth2/access_token` with consumer
credentials. Access tokens last two hours. Alternatively use
[Basic authentication](https://support.atlassian.com/bitbucket-cloud/docs/using-api-tokens/) with
Atlassian email and a scoped API token.
[GET /2.0/user](https://developer.atlassian.com/cloud/bitbucket/rest/api-group-users/) on
api.bitbucket.org supplies `uuid`. L13 reads Git trees at a selected ref over HTTPS or from a local
clone. L20 §3.6 owns per-event keys across polling and hooks. Never infer REST access from MCP
sign-in.

**Read scopes.** Match API-token permissions to operations.
[Identity](https://developer.atlassian.com/cloud/bitbucket/rest/api-group-users/) uses
`read:user:bitbucket`,
[repositories](https://developer.atlassian.com/cloud/bitbucket/rest/api-group-repositories/) use
`read:repository:bitbucket`,
[pull requests](https://developer.atlassian.com/cloud/bitbucket/rest/api-group-pullrequests/) use
`read:pullrequest:bitbucket` and
[pipelines](https://developer.atlassian.com/cloud/bitbucket/rest/api-group-pipelines/) use
`read:pipeline:bitbucket`.

**Events.** Read
[pull requests](https://developer.atlassian.com/cloud/bitbucket/rest/api-group-pullrequests/) under
`/2.0/repositories/{workspace}/{repo_slug}/pullrequests` using `id`, `state`, `source.commit.hash`
and `updated_on`.
[Repository requests](https://support.atlassian.com/bitbucket-cloud/docs/api-request-limits/) scale
from 1,000 to 10,000/hour.
[Repository hooks](https://support.atlassian.com/bitbucket-cloud/docs/manage-webhooks/) require
administration for setup and allow 50 per repository.
[5xx delivery](https://support.atlassian.com/bitbucket-cloud/docs/troubleshoot-webhooks/) gets up to
two more attempts. Check raw-body HMAC-SHA256 in `X-Hub-Signature` before event deduplication. Local
vector with 32 zero bytes as key and UTF-8 `{}` as body gives
`sha256=22f8eea909400af98adf3681a9f31923ef6b7fcba4abb553d92823a3e9d5c25e`. This checks encoding
only.

**Disconnect.** Use manual consumer review in Bitbucket settings and rotate copies in
[Atlassian token settings](https://id.atlassian.com/manage-profile/security/api-tokens).

**Published example, 2026-12-29.** The documented example reproduces. It is the same pair as Jira's.
See the [M7 check](verification.md#event-signatures-and-bridges-2026-12-29).

**Not verified.** Atlassian MCP registration, REST token reuse, complete coverage of forge
operations, token expiry discovery, retry timing, history retention, same-client sibling grants and
superseded refresh-token revocation need vendor evidence or controlled testing. No account,
installation or callback was exercised. This record alone cannot pass L16 AC 14.
