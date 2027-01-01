# Bitbucket setup

Review only Bitbucket tools on the shared Atlassian service. Native access requires an OAuth consumer with the first callback below or an API token with account email. Choose read:user:bitbucket and read access for repository, pull request and pipeline data. Authorize writes independently.

[Vendor instructions](https://support.atlassian.com/bitbucket-cloud/docs/use-oauth-on-bitbucket-cloud/) · [Evidence and open checks](../bitbucket.md)

Review the connection methods in order. `oauth-mcp`, `byo-oauth`, `token` (Authorization).

Register the supported loopback callbacks exactly. Confirm vendor support before entering credentials.

- `http://127.0.0.1:47613/oauth/callback`

## Permissions to review

- Read data (read). `list_repositories`, `list_pull_requests`, `list_pipelines`, `get_diff`, `getAccessibleAtlassianResources`, `getBitbucketRepository`, `listBitbucketRepositories`, `listBitbucketWorkspaces`, `listBitbucketRepoPullRequests`, `getBitbucketRepoPullRequest`, `getBitbucketRepoPullRequestDiff`, `listBitbucketRepoPipelines`
- Make changes (write). `create_pull_request`, `update_pull_request`, `comment`, `review_pull_request`, `rerun_pipeline`, `createBitbucketRepoPullRequest`, `addBitbucketRepoPullRequestComment`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
