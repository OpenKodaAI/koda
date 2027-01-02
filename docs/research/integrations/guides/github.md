# GitHub setup

Check your gh session for the selected host. Otherwise supply a public OAuth App ID with device flow enabled or use a fine-grained PAT restricted to selected repositories. Remove the app at GitHub after disconnecting. CLI sessions stay intact. Repository hook management needs separate permission.

[Vendor instructions](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps) · [Evidence and open checks](../github.md)

Review the connection methods in order. `cli`, `device`, `token` (Authorization).

## Your own app

The dialog has a shorter form of these steps, with the page to open and the values to copy.

1. Open the form for a new OAuth app on GitHub. Koda does not use the homepage and callback addresses, so any address works. [github.com](https://github.com/settings/applications/new)
2. Select “Enable Device Flow” and register the app.
3. Copy the client ID into the field below.

## Permissions to review

- Read repositories (read). `list_repositories`, `list_pull_requests`, `list_issues`, `get_diff`, `get_file`, `list_workflows`
- Open pull requests (write). `create_pull_request`, `update_pull_request`, `review_pull_request`
- Comment on issues (write). `comment_issue`, `add_label`
- Merge pull requests (write). `merge_pull_request`
- Re-run workflows (write). `rerun_workflow`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
