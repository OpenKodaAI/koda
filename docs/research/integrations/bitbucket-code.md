# Bitbucket Cloud for Code

2026-12-17 · M6 public documentation review · L20 §§3, 5.1, 5.3, 5.6–5.12, AC 21 and 40

This supplements [the account review](bitbucket.md). Scope is Bitbucket Cloud REST 2.0 and Git.
The conclusions below are based on published contracts and local source inspection at `60df5345`.
No account, installation, Git transfer, webhook or mutation was exercised.

## Credentials and scopes

| Native L16 account                                                                       | REST on `api.bitbucket.org/2.0`                                      | HTTPS Git helper for `bitbucket.org`                                                                  |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| [Consumer OAuth](https://developer.atlassian.com/cloud/bitbucket/rest/intro/)            | Bearer access token                                                  | `x-token-auth` with the access token as password                                                      |
| [Scoped API token](https://support.atlassian.com/bitbucket-cloud/docs/using-api-tokens/) | Keep M5 Basic with Atlassian email. Atlassian also documents Bearer. | Choose `x-bitbucket-api-token-auth`. Bitbucket also accepts the Bitbucket username or `x-token-auth`. |

The common `x-token-auth` username works under both documented contracts if the existing port
returns only the token. Restrict eligibility to native grants before resolving it. An MCP session
proves neither REST nor Git authority. Keep credentials out of URLs. The
[revised retirement schedule](https://community.atlassian.com/forums/discussion/3237429/deprecation-notice-bitbucket-cloud-app-password-brownout-schedule-and-next-steps)
dates permanent app password shutdown to July 28, 2026. June 9 began brownouts. Offer no fallback.
Recognize [ssh.bitbucket.org for SSH](https://support.atlassian.com/bamboo/kb/prepare-bamboo-data-center-repositories-for-bitbucket-cloud-ssh-hostname-change/)
after the December 10 transition. Keep SSH on the user's agent and the HTTPS allowlist unchanged.

In M5, `src/core/integrations/accounts/destination.ts` restricts `forge` to GitHub and GitLab
and also uses it to allow custom base URLs. In `accounts/credentials.ts`, `forgeCredential` uses
that predicate and defaults to a .com hostname. Add a separate fixed Cloud host check for native
Bitbucket accounts. Preserve the custom-origin restriction. Reuse `native/auth.ts` for API
authorization. `native/mixed.ts` only implements listing one PR page and basic PR creation.
The integration catalogue advertises more operations than that handler implements.

Scope pairs below list OAuth first. For API tokens append `:bitbucket` to each abbreviated scope.
Use the rights for the actual operation and independently enforce Koda write and send approvals.

| Operation                                                                                                                                                                                             | OAuth                                    | API token                                                                                                        |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| [Identify account by UUID](https://developer.atlassian.com/cloud/bitbucket/rest/api-group-users/)                                                                                                     | `account`                                | `read:user`                                                                                                      |
| [Repository](https://developer.atlassian.com/cloud/bitbucket/rest/api-group-repositories/), fetch, [commit statuses](https://developer.atlassian.com/cloud/bitbucket/rest/api-group-commit-statuses/) | `repository`                             | `read:repository`                                                                                                |
| Push                                                                                                                                                                                                  | `repository:write`                       | `read:repository`, `write:repository`                                                                            |
| [PR reads, comment creation and thread resolution](https://developer.atlassian.com/cloud/bitbucket/rest/api-group-pullrequests/)                                                                      | `pullrequest`                            | `read:pullrequest`                                                                                               |
| Create, update, decline, approve, request changes or merge                                                                                                                                            | `pullrequest:write`                      | `read:pullrequest`, `write:pullrequest`                                                                          |
| [Pipelines, steps and logs](https://developer.atlassian.com/cloud/bitbucket/rest/api-group-pipelines/)                                                                                                | `pipeline`                               | `read:pipeline`                                                                                                  |
| Dispatch or stop                                                                                                                                                                                      | `pipeline:write`                         | Dispatch needs `read:pipeline` and `write:pipeline`. Stop lists `write:pipeline`.                                |
| [Repository hook creation and deletion](https://developer.atlassian.com/cloud/bitbucket/rest/api-group-repositories/)                                                                                 | `webhook` and subscribed resource access | Create with `read:webhook` and `write:webhook`. Delete with `delete:webhook`. Require repository administration. |

## Pull requests and forks

Use the [PR reference](https://developer.atlassian.com/cloud/bitbucket/rest/api-group-pullrequests/)
under `/repositories/{workspace}/{repo_slug}/pullrequests`. List defaults to open. Repeat `state`
for multiple states. Partition open results by boolean `draft` across pages. POST supports
`title`, source branch, optional destination, description, reviewers and `draft`.
[Drafts](https://support.atlassian.com/bitbucket-cloud/docs/draft-pull-requests/) prevent merging.
Use PUT only for open PRs and POST `/decline` to close. Reopening a comment thread does not
reopen a declined PR. Keep unsupported transitions unavailable unless verified. For reviewer
requests resolve an unambiguous user UUID and preserve existing reviewers.

[Cross-workspace fork support ended July 1](https://support.atlassian.com/bitbucket-cloud/docs/fork-a-repository/).
Same-workspace forks still require comparing repository UUIDs. Re-read the PR and hydrate a
partial source repository via the authenticated repository endpoint. Validate identity, HTTPS
clone host, path and both refs before fetching with the destination account. Use L20 §5.1's
post-fetch hash check, including the 12-hex minimum for short hashes. A moved branch must leave
no newly created branch. Missing or inaccessible source leaves diff-only review. PR `/diff`
and `/diffstat` redirect. Validate each API target before sending authorization and avoid the
[deprecated merge query parameter](https://developer.atlassian.com/cloud/bitbucket/changelog/).

Use `/activity`, `/comments`, `/approve` and `/request-changes`. Comments carry `content.raw`,
a reply's `parent.id` or inline `path` with `from` for old lines and `to` for new lines. Validate
against the latest diff. POST or DELETE `/comments/{id}/resolve` to resolve or reopen a thread.
Track successful comment IDs independently of the final review action so a failed approval
cannot duplicate notes. Keep Koda's self-approval refusal even though
[Bitbucket allows self-approval](https://support.atlassian.com/bitbucket-cloud/docs/suggest-or-require-checks-before-a-merge/).
Use current participants and explicit change requests. A single approval cannot prove all
required approvals. The request-changes response example itself shows an approved participant,
so verify the refreshed state before projecting a decision.

## Merge and tracker limits

The [November 26 release](https://developer.atlassian.com/cloud/bitbucket/changelog/) adds
`GET /{id}/mergeability/checks` under the PR collection. Evaluate each check's `blocking` flag.
Distinguish Git conflicts from other blockers. Incomplete or unavailable evidence stays
`checking`. A failed advisory check alone cannot establish a block.

The [merge endpoint](https://developer.atlassian.com/cloud/bitbucket/rest/api-group-pullrequests/)
documents strategy, message, source closure and async processing. It gives no documented atomic
expected source SHA or conditional equivalent. A successful read of A followed by a push of B
before POST can merge unreviewed B. An active merge queue can also turn POST into a 202 with a
task link. Enqueueing is not completion. Queue strategies include `merge_commit`, `squash` and
`rebase_merge`. Never equate fast-forward with rebase.

**L20 AC 21 and R2331**. Keep the merge action. Require explicit acceptance of
the race for the specific head and method, then refresh the head immediately
before submission. Reject any observed mismatch with `forge.head_changed`.
Verify zero writes on missing consent or mismatch. Validate the task link on
the same account and resource, poll the task and check the PR before reporting
success. Preserve an unknown result if the final state cannot be verified.
[Automatic merge when builds pass](https://support.atlassian.com/bitbucket-cloud/docs/suggest-or-require-checks-before-a-merge/)
exists in Bitbucket. Neither that setting nor a merge queue proves a reversible per-PR toggle
with the required guard. Keep `forge.auto_merge_unavailable` and no local watcher.

[Atlassian confirmed removal on August 20](https://community.atlassian.com/forums/discussion/3193882/announcing-sunset-of-bitbucket-issues-and-wikis).
Native issues disappeared from both UI and API. Disable Bitbucket issue reads, assignment, polling
and triggers regardless of historical flags. Explain the retirement without suggesting a
repository setting or implicitly switching to Jira. Preserve explicitly linked
Jira and Linear projects, their issue lists and supported actions.

## Checks, pipelines and observation

Read statuses for the exact head commit, keyed by commit and status key. Reconcile all pages
before declaring completion. Use the [Pipelines API](https://developer.atlassian.com/cloud/bitbucket/rest/api-group-pipelines/)
for list/detail, steps as jobs, and byte ranges on step logs within L20 limits. Keep one stage
unless actual stage membership is available. Project only allowed fields before caching. Dispatch
a new explicit target through POST `/pipelines`, cancel via POST `/{uuid}/stopPipeline` under
that collection. Resuming a paused step and dispatching a new run have different effects from
retrying failed jobs. Return `forge.action_unsupported` for unverified retries.

Follow [opaque next links](https://developer.atlassian.com/cloud/bitbucket/rest/intro/) within
the expected API origin and resource, with bounded pages and cycle detection. Use validators
only where supplied. [Rolling rate limits](https://support.atlassian.com/bitbucket-cloud/docs/api-request-limits/)
start at 1,000 repository requests per hour and can scale to 10,000 for eligible callers.
Where present, `X-RateLimit-NearLimit` marks less than 20% remaining. The limit header is a
ceiling. Slow down on that signal and honor retry guidance on 429.

[Verify signatures](https://support.atlassian.com/bitbucket-cloud/docs/manage-webhooks/) on raw
bytes before processing [event payloads](https://support.atlassian.com/bitbucket-cloud/docs/event-payloads/).
Use PR, approval, change-request and commit-status deliveries to refresh canonical objects.
Poll terminal states too, since disappearance from the open list cannot distinguish merge
from decline. Use vendor `updated_on` for PR changes. Approval and change-request examples have
user and date without a review ID. Pipeline run spans include `pipeline_run.run_number` and
`pipeline.uuid`. Validate the same occurrence through polling before emitting L20 §3.6 events.
Where the operands differ, use hooks for refresh only until the spec defines a shared key.

**Still unverified** — live permission enforcement, PUT draft transitions, exact participant
state values, inline side behavior, partial clone-link shapes, atomic merge protection, stage
membership, retry endpoints, conditional GET coverage, review and attempt identity across paths,
and a native release-published equivalent. Do not synthesize missing IDs, use receipt times or
equate a tag push with publication. These are documentation findings, not passing AC tests.
