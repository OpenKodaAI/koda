# Native connector composition and evidence

Import `createNativeConnectors`, `NativeConnectors`, `NativeDeps` and
`NativeContext` from `src/core/integrations/native`. Inject the catalogue,
guarded transport, clock and an on-demand CLI reader. One operation binds one
account and original method index. Authorize the current user, method, account,
region, origin and scope before calling. Only forward the reviewed origin of
a self-hosted forge. Replace credentials through Accounts and call `close()`
on shutdown. A CLI method resolves the token for the selected hostname every
time. Pass Bitbucket email in `fields.email` and the Trello key in
`fields.apiKey` for a user registration. The caller compares the probed ID
before persisting an API credential. Missing reported permissions confer no
access. The caller also owns Google sibling-grant warnings before revocation.

## Vendor sources

The public documentation review of December 16, 2026 supplemented the checked-in
vendor notes. It establishes request shapes only. No account grant was used.

- GitHub requests follow the installed Octokit REST endpoint table. GitLab
  uses the installed Gitbeaker resources with a guarded requester, including
  [merge requests](https://docs.gitlab.com/api/merge_requests/).
- [Bitbucket pull requests](https://developer.atlassian.com/cloud/bitbucket/rest/api-group-pullrequests/)
  document the workspace and repository path.
- [Vercel user](https://vercel.com/docs/rest-api/reference/endpoints/user/get-the-user)
  and [create deployment](https://vercel.com/docs/rest-api/reference/endpoints/deployments/create-a-new-deployment)
  document the user and deployment ID paths. See the Vercel evidence for listing.
- Intercom [admin identity](https://developers.intercom.com/docs/references/rest-api/api.intercom.io/admins/identifyadmin)
  and [admin replies](https://developers.intercom.com/docs/references/2.17/rest-api/api.intercom.io/models/admin_reply_conversation_request)
  document the admin and the comment or note payload. Use the regional host.
- Trello [authorization](https://developer.atlassian.com/cloud/trello/guides/rest-api/authorization/),
  [members](https://developer.atlassian.com/cloud/trello/rest/api-group-members/)
  and [cards](https://developer.atlassian.com/cloud/trello/rest/api-group-cards/)
  document header credentials, board lookup and card creation.
- [Dropbox SDK routes](https://raw.githubusercontent.com/dropbox/dropbox-sdk-js/main/lib/routes.js)
  include current account, file metadata and upload. The account probe needs
  `account_info.read` in addition to the file read permissions.
- Drive [account fields](https://developers.google.com/workspace/drive/api/reference/rest/v3/about/get)
  and [file creation](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/create)
  complement the listing, export and changes references in the Drive evidence.
- [GitHub REST authentication](https://docs.github.com/en/rest/authentication/authenticating-to-the-rest-api)
  documents the SSO header. [GitLab users](https://docs.gitlab.com/api/users/)
  include the blocked account state. A generic 403 establishes neither condition.
- [GitLab personal access tokens](https://docs.gitlab.com/api/personal_access_tokens/)
  document self lookup and scope details. A verified active token can report its
  own string scopes. Granular permissions are not expanded into broad grants.
- [GitLab token expiration](https://docs.gitlab.com/user/profile/personal_access_tokens/)
  uses midnight UTC on the date returned. The
  [GitHub header](https://github.blog/changelog/2021-07-26-expiration-options-for-personal-access-tokens/)
  has an observed UTC representation in a
  [public CLI response](https://github.com/cli/cli/issues/13270). This is observed
  syntax, not a stability guarantee. Invalid or missing dates confer no deadline.

## Composition boundaries

- `definitions(id)` returns the implemented catalogue subset with raw tool name,
  scope, classes and strict Zod input. The registry prefixes the name with the
  integration key. It owns delivery gates, agent access, preview, taint, output
  budget, activity and forwarding a confirmed `vendorItemId`. `execute` takes the
  raw name and parsed arguments without account routing fields. List tools can
  return a single page. They do not claim complete project inventory.
- `identity` and `test` use the connected method. For `probeApi` pass the separate
  token method. Check `messageRef.params.reason` on `integrations.account_expired`.
  CLI failure and 401 report `cli_logged_out` and `token_rejected`. GitHub SSO and
  a blocked GitLab user report `sso_required` and `suspended`. Map those two to
  account error. Do not store the response URL. A plain 403 reports missing scope.
- `browse`, `changes` and `readFile` take a fresh account context followed by
  the L13 `ConnectorAccount` arguments for `browse`, `changes` and `fetchFile`.
  Preserve opaque selection IDs and cursors. Drive HTML extraction uses the
  validated ZIP reader, Sheets CSV is the first worksheet, and media is bounded
  at 25 MiB. Missing, incomplete and reset cursors never justify applying old
  removals. Graph site browsing needs an existing site ID. Graph-only policy
  rejects a 302 download, including preauthenticated destinations.

## Evidence and remaining verification

The offline runs `m5-native-red1`, `m5-native-red2`, `m5-native-check3`,
`m5-native-joint2` and `m5-native-joint3` recorded missing implementations or
failing cases before each group of changes. The account test run
`m5-native-check2` passed eight checks. `m5-native-joint1` passed 54 tests
and caught three account ID type mismatches in a fixture. The next run found
three methods above the complexity threshold, corrected in the health pass.
The initial CLI and device identity tests exercise the adapter after credentials
are supplied. They do not test a real CLI process, token exchange or vault.

- L16 AC 10, 11, 12, 29 and 37 still require Accounts and OAuth composition.
  AC 27 uses in-memory transport fixtures, including both auth slots on Trello,
  Drive and Dropbox. Live credentials, callbacks, release gates, registration,
  real network behavior and independent revocation remain unverified.
- L13 AC 24 and R548 exercise the connector half. Repeat the full indexing flow
  with L13 and real source composition. Graph site page content, arbitrary
  site discovery and a safe destination policy for redirected downloads are open.
- GitHub has 13 handlers. GitLab has 11 and leaves `push_branch` to the L20
  Git execution path. This pass does not claim the full forge workflow.
  Bitbucket pull requests, regional Intercom conversation search and replies,
  Vercel deployment listing and redeploy, Trello boards and card creation, Drive
  and Dropbox folder listing and upload, Graph folders, Calendar events, Zoom
  meetings and recordings, YouTube playlist items and Discord message history
  have selected handlers. Gmail and Telegram identity probes are available.
  Recheck remaining catalogue operations and authenticated scopes with M6 and
  M7. No bridge intake, SQL or webhook producer is registered by this module.

The expanded `m5-native-final1` run found one incorrect Vercel fixture request
index after adding a separate Intercom identity check. The corrected run
`m5-native-final2` passed 95 tests across 13 native, catalogue and knowledge
test files with Vitest capped at eight workers. Core TypeScript and scoped
ESLint with a maximum cyclomatic complexity of 15 passed in the same run.
The combined application checks remain with the integration build.
