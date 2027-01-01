# GitLab setup

Choose GitLab.com or your own instance. Check glab for that host. For device sign-in register a non-confidential application on that instance or use a scoped PAT. Retest grants after rotation. Only grant project hook management when requested.

[Vendor instructions](https://docs.gitlab.com/api/oauth2/) · [Evidence and open checks](../gitlab.md)

Review the connection methods in order. `cli`, `device`, `token` (PRIVATE-TOKEN).

## Permissions to review

- Read repositories (read). `list_repositories`, `list_merge_requests`, `list_issues`, `get_diff`, `list_pipelines`, `get_file`
- Push branches (write). `push_branch`
- Full API access (write). `create_merge_request`, `update_merge_request`, `comment_issue`, `review_merge_request`, `rerun_pipeline`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
