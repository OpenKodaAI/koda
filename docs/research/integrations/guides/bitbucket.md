# Bitbucket setup

Review only Bitbucket tools on the shared Atlassian service. Native access requires an OAuth consumer with the first callback below or an API token with account email. Choose read:user:bitbucket and read access for repository, pull request and pipeline data. Authorize writes independently.

[Vendor instructions](https://support.atlassian.com/bitbucket-cloud/docs/use-oauth-on-bitbucket-cloud/) · [Evidence and open checks](../bitbucket.md)

Review the connection methods in order. `oauth-mcp`, `byo-oauth`, `token` (Authorization).

## Your own app

The dialog has a shorter form of these steps, with the page to open and the values to copy.

1. In Bitbucket, open the settings of your workspace, then “OAuth consumers”, and select “Add consumer”.
2. Name it “Koda” and enter this callback URL.

   - `http://127.0.0.1:47613/oauth/callback`

3. Allow reading the account, repositories, pull requests and pipelines. Add writing for what your agents may change.
4. Save, open the consumer and copy the key and the secret into the fields below.

## Permissions to review

- Read data (read). `list_repositories`, `list_pull_requests`, `list_pipelines`, `get_diff`, `getAccessibleAtlassianResources`, `getBitbucketRepository`, `listBitbucketRepositories`, `listBitbucketWorkspaces`, `listBitbucketRepoPullRequests`, `getBitbucketRepoPullRequest`, `getBitbucketRepoPullRequestDiff`, `listBitbucketRepoPipelines`
- Make changes (write). `create_pull_request`, `update_pull_request`, `comment`, `review_pull_request`, `rerun_pipeline`, `createBitbucketRepoPullRequest`, `addBitbucketRepoPullRequestComment`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
