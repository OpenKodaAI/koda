# Integration evidence review, 2026-12-16

The [M5 index](../../testing/verify-log.md#m5) maps the 71 marker lines at
`3a4da74e` to their current locations. A verified result covers only its stated
observation. Each vendor record links primary documentation and names remaining
questions. Regional observations apply to the named site only. The capture does
not attest the client location, account region or a self-hosted deployment.

## Catalogue

The [catalogue](../../../resources/catalogue/integrations.json) has 44 cards,
43 dated account records and one Webhooks destination. Four of them were added and reviewed on
2027-01-02: [Magnific](magnific.md), [Higgsfield](higgsfield.md), [vidIQ](vidiq.md) and
[Blender](blender.md). What follows is about the other 40. The [snapshot](discovery.json)
contains 92 unauthenticated HTTPS GET responses across vendors, guides and packages.
80 returned 200, five returned 404, three returned 401 and one each returned
301, 307, 400 and 405. Redirects were not followed. The
[discovery notes](discovery.md#six-required-paths) identify the actual resources
and issuers. Replaying a recorded failure can be a successful comparison.

- [GitHub](github.md) and [GitLab](gitlab.md) rejected unsigned identity requests.
  The GitHub root identifies its user route. GitLab.com advertises device flow.
  The report evaluates the native token option. Neither result demonstrates CLI
  reuse, a project registration, device consent or actual token acceptance.
- [Linear](linear.md), [Notion](notion.md) and [Sentry](sentry.md) have matching
  resource and issuer metadata, registration endpoints, S256 and public token
  authentication. [Hugging Face](hugging-face.md) advertises the Bearer header.
  No tools, identity or effective scope were observed under a grant.
- The [report](../../../scripts/check-integrations-report.ts) compares fields
  and proposes a method index or failure. The [drift cases](../../../test/fixtures/integration-catalogue/check.test.ts)
  inject changed responses. The offline command cannot establish L16 AC 14's
  actual weekly run, issue publication or release switch. M5 needs deployment
  authorization and run evidence. M11 must repeat the network check before
  release. The project metadata domain and app registrations remain external.

### Public recheck on December 17, 2026

At 12:48 UTC the live command found one unreachable record among 39. Dropbox
discovery returned a global IPv6 address before a global IPv4 address. The IPv6
route failed with `EHOSTUNREACH` on the macOS arm64 runner. An IPv4-first control
returned HTTP 200 with the same projected fields as the snapshot. R2241 keeps
the original host and address checks under one deadline and permits a second
family only on a missing route.

At 12:53 UTC `pnpm check:integrations --live` returned zero differences across
39 records. All six required public paths matched. GitHub and GitLab selected
token index 2, Linear, Notion and Sentry selected MCP OAuth index 0, and Hugging
Face selected token index 0. This run used public HTTPS, no credentials and no
redirects. It establishes no account acceptance, weekly schedule or publication.

At 13:04 UTC the live release command completed in 23.9 s with no differences
across the 39 account records. It wrote a separate review candidate. Among
the 40 entries, 17 had a supported method index and 23 remained unverified.
The six required paths matched the earlier run. Apart from verification fields
the candidate matched the bundled data, including the original method order.
The checked-in bundle remained unchanged. An offline attempt to generate a
release candidate exited with code 2 and wrote no file.

```sh
pnpm check:integrations --release --live --candidate="$candidate"
```

Set `candidate` to an unused path outside the source tree. Review any change
before adopting it. The [release tests](../../../src/core/api/compose/m5-release.test.ts)
use fixtures to exercise a reviewed selection. A live probe cannot establish
whether an authenticated operation will succeed. Deployment, scheduling,
issue creation and signed release inclusion still need separate evidence.

At 13:31 UTC a manual invocation of
`pnpm check:integrations --weekly --live` completed in 24.1 s. It compared
the same 39 records and selected the same six required method indexes without
drift. No issue was proposed. This checks the weekly mode with live metadata,
independently of a scheduler.

### Public recheck on December 31, 2026

The live release command compared 39 records and found two differences.

- **ClickUp** no longer lists `client_secret_post` for its token endpoint. `none`, S256 and the registration
  endpoint are still there, and Koda uses only these. The [snapshot](discovery.json) has the new list.
- **GitHub** answered 403. The network where this ran does not let requests to its API through, so this says
  nothing about GitHub. Run the command again on another network before a release.

For the same reason no release candidate was written. The job `integrations` runs the weekly mode and opens
the issue. It has not run on GitHub yet.

### Public recheck on January 2, 2027

Every address of the [snapshot](discovery.json) was read again, and 17 were added: the servers of Trello,
Dropbox and Intercom EU and the six Datadog sites outside US1. It has 109 records now, 99 of them with
status 200. The three records of GitHub stay as they were, because the network where this ran signs
requests to it. No endpoint, issuer or PKCE method changed at the known addresses. The v1 addresses of
Atlassian answer again, and Koda stays on v2.

The [sign-in review](sign-in-review.md) has the result for each of the 40 entries. The report now accepts
an issuer that registers a client with a secret, as Supabase and Hugging Face do, and no longer offers the
browser of Vercel and PagerDuty as the verified way while Koda has no published client.

## Knowledge reads

The documented pairs are [Notion](notion.md) `notion-search` and `notion-fetch`,
and [Confluence](confluence.md) `searchConfluence` and `getConfluenceContent`
on the [v2 tool list](https://support.atlassian.com/atlassian-ai-gateway/docs/supported-tools/). M5 checks the authorized listing per account. Content
traversal and REST fallback need the corresponding workspace and permissions.

M6 must exercise each native read against a controlled account. Preserve the
last complete snapshot on incomplete enumeration or a failed download.

| Source                   | Cursor and identity                                                                  | Check before publishing                                                                                              |
| ------------------------ | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| [Drive](google-drive.md) | Initial page token, changes.list and newStartPageToken. Compare file id and version. | Docs exports are ZIP archives. CSV covers only the first sheet. Export limit is 10 MB.                               |
| [Dropbox](dropbox.md)    | list_folder and continue until has_more is false. Track cursor and path/revision.    | Handle tombstones without a revision and reset on 409. Check the separate long-poll host.                            |
| [Graph](microsoft.md)    | Follow nextLink to deltaLink. Key by drive and item. Restart on 410.                 | Validate the separate download destination without forwarding Graph credentials. Verify SharePoint pages separately. |

## Task sync

[Linear](linear.md) documents `list_issues` and `get_issue`. Its published schema
allows a comment id. [Jira](jira.md) documents `searchJiraIssuesUsingJql` and
`getJiraIssue` and accepts properties at comment creation. M7 needs authorized
tool schemas, issue history and comment access. Simulate a lost create response,
read back the UUID or `koda.outbox` property and confirm one upstream comment
after recovery before claiming idempotence.

## Events

M7 owns actual intake and adapter tests. Missing quotas, retention, history
fields, retry schedules and receiver counts in each linked record are unknown.
They depend on the plan, installed app, API version or controlled deliveries.
No signature from a vendor account was collected. The published examples are in
[the next section](#event-signatures-and-bridges-2026-12-29).

- Recomputed the **21 synthetic digests** below with the exact UTF-8 inputs and
  32 zero bytes specified in the individual records. All matched. HMAC-SHA1
  applies to [Intercom](intercom.md), [Trello](trello.md) and [Vercel](vercel.md).
  The remaining 18 use HMAC-SHA256. Compare base64 for Trello, GitLab, HubSpot
  and Shopify, hex otherwise, after separating the documented header framing.
  These checks do not validate vendor header selection or freshness.
- [GitHub](github.md), [GitLab](gitlab.md), [Bitbucket](bitbucket.md),
  [Linear](linear.md), [Jira](jira.md), [Notion](notion.md), [ClickUp](clickup.md),
  [Sentry](sentry.md), [Slack](slack.md), [Stripe](stripe.md), [Airtable](airtable.md),
  [Asana](asana.md), [HubSpot](hubspot.md), [PagerDuty](pagerduty.md),
  [Shopify](shopify.md), [Zoom](zoom.md), [Dropbox](dropbox.md) and
  [WhatsApp](whatsapp.md) each describe the covered bytes. GitLab's signed
  example differs from legacy token equality. Jira OAuth hooks differ from
  shared-secret hooks. Slack and Stripe sign timestamps. GitHub signs only
  the body. The 30/90-day delivery reservations are Koda policy.
- Treat MCP-to-API reuse for Linear, Jira, Notion, Sentry and ClickUp as
  unproven. A token accepted by an MCP resource provides no evidence of a
  second audience. Validate event access independently. Check Linear change
  history and Jira changelog IDs before deriving field transitions.
- Recovery varies. GitHub has no automatic retry, Stripe retains events for
  30 days and WhatsApp retries for up to seven days without an L18 poll path.
  [Gmail](gmail.md) Pub/Sub retention differs from
  [mailbox history](https://developers.google.com/workspace/gmail/api/guides/sync),
  which can last less than a week. An expired history cursor requires full sync on 404. [Calendar](google-calendar.md)
  and [Drive](google-drive.md) channel tokens do not sign the body. [YouTube](youtube.md)
  uses an uploads playlist. [Postgres](postgres.md) loses notifications while offline.
- [Cloudflare](cloudflare.md), [Datadog](datadog.md), [Hugging Face](hugging-face.md),
  [Supabase](supabase.md) and [Zapier](zapier.md) custom headers alone cannot
  prove a signed L18 preset. Verify dynamic signing before relying on it.
- Quotas differ by resource. GitHub allows 20 hooks per repository event.
  Airtable limits an OAuth integration to two per base. Neither establishes a
  free slot. M7 and M10 need a desktop and host to test independent delivery
  and cleanup. [Telegram](telegram.md) polling excludes a simultaneous webhook.
  [Discord](discord.md) uses Gateway resume. Test attachment limits and
  sender pairing for both and WhatsApp under M7. A second poller must not
  consume the desktop's updates.

## Event signatures and bridges, 2026-12-29

Public pages and public source files only, read on 2026-12-29. No vendor API was called, no account
was used and no delivery was received. [L18 §5.5](../../spec/logic/L18-automations.md) calls a
vector the vendor's own published example or a delivery recorded from an owner account (R4111). The
synthetic digests above are neither.

### Published examples that reproduce

`createHmac` of `node:crypto` in Node 22.24.0 produced each published value from the published key
and the exact published bytes. The same check with one changed bit in the body failed in every case.
The last column shows the start of the expected value. Keys that look like real tokens are not
repeated here. They stand in the linked source.

| Scheme      | Source of key, body and value                                                                                                                                                                                                                                | Version                            | Key and body                                                   | Expected value         |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------- | -------------------------------------------------------------- | ---------------------- |
| `standard`  | [Library test](https://github.com/standard-webhooks/standard-webhooks/blob/main/libraries/python/tests/test_webhooks.py) of the specification                                                                                                                | Specification 1.0.0, library 1.4.2 | Key in source, 20 bytes                                        | `v1,g0hM9SsE+OTP…`     |
| `standard`  | [Svix manual verification](https://docs.svix.com/receiving/verifying-payloads/how-manual), a second author of the same scheme                                                                                                                                | Page                               | Key in source, 45 bytes                                        | `v1,rAvfW3dJ/X/q…`     |
| `github`    | [Validating deliveries](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries)                                                                                                                                                    | Page                               | `It's a Secret to Everybody`, `Hello, World!`                  | `sha256=757107ea0eb2…` |
| `jira`      | [Secure admin webhooks](https://developer.atlassian.com/cloud/jira/platform/webhooks/)                                                                                                                                                                       | Cloud page                         | `It's a Secret to Everybody`, `Hello World!`                   | `sha256=a4771c39fbe9…` |
| `bitbucket` | [Manage webhooks](https://support.atlassian.com/bitbucket-cloud/docs/manage-webhooks/)                                                                                                                                                                       | Cloud page                         | The same pair as Jira                                          | `sha256=a4771c39fbe9…` |
| `slack`     | [Verifying requests](https://docs.slack.dev/authentication/verifying-requests-from-slack)                                                                                                                                                                    | Page                               | Key in source, 362 bytes, time 1531420618                      | `v0=a2114d57b48e…`     |
| `stripe`    | [Test](https://github.com/stripe/stripe-dotnet/blob/master/src/StripeTests/Services/Events/EventUtilityTest.cs) and [body](https://github.com/stripe/stripe-dotnet/blob/master/src/StripeTests/Resources/event_test_signature.json) of Stripe's .NET library | 53.3.0                             | `webhook_secret`, 484 bytes, time 1533204620                   | `v1=2220f87ef101…`     |
| Notion      | [Webhooks, step 3](https://developers.notion.com/reference/webhooks)                                                                                                                                                                                         | Page                               | Key in source, the compact verification body                   | `sha256=461e8cbcba8a…` |
| HubSpot v3  | [Request validation](https://developers.hubspot.com/docs/apps/developer-platform/build-apps/authentication/request-validation), Java example                                                                                                                 | Signature v3                       | Key in source, 268 bytes, `POST`, URI and time in milliseconds | `gbj1XPRvUt0n…`        |
| PagerDuty   | [Test](https://github.com/PagerDuty/go-pagerduty/blob/main/webhookv3/webhookv3_test.go) of the Go library in PagerDuty's organization                                                                                                                        | 1.8.0                              | Key in source, 1,655 bytes                                     | `v1=0c0b9495b893…`     |
| `shopify`   | [Test](https://github.com/Shopify/shopify-app-js/blob/main/packages/apps/shopify-api/lib/webhooks/__tests__/validate.test.ts) of Shopify's JavaScript library                                                                                                | 15.2.0                             | `test_secret_key`, `{"foo": "bar"}`                            | `B23tXN681gZ0…`        |
| `whatsapp`  | [Test](https://github.com/WhatsApp/WhatsApp-Nodejs-SDK/blob/main/src/__tests__/utils.test.ts) and [key](https://github.com/WhatsApp/WhatsApp-Nodejs-SDK/blob/main/jest.config.ts) of Meta's Node library                                                     | Archived June 2023                 | `TEST_APP_SECRET`, `test`                                      | `0c61947b610d…`        |

Limits. An example proves the key encoding, the signed bytes and the output encoding. It does not
prove which headers a current delivery carries, its event fields or its retries. The Stripe,
PagerDuty, Shopify and WhatsApp values come from the vendor's own library test, because the vendor's
page shows no complete example. Stripe's [page](https://docs.stripe.com/webhooks/signature) adds
that `v0`, `secret`, `destination` and `payload` entries of the header must never authenticate a
request.

### Schemes without a usable vector

Each of these stays on polling until an owner account delivers one signed request (R4111). All have
a poll path in L18 §5.7.1, except the five custom-header vendors in the last row.

| Scheme                                              | What the vendor publishes                                                                                                                                                                                                                                                                                               | Status                                  |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `linear`                                            | [Webhooks](https://linear.app/developers/webhooks) shows one signature without its key or body. Tests of SDK 104.3.0 compute theirs at run time.                                                                                                                                                                        | No vector                               |
| `sentry`                                            | [Webhooks](https://docs.sentry.io/organization/integrations/integration-platform/webhooks/) shows the function only. The [public serializer test](https://github.com/getsentry/sentry/blob/master/tests/sentry/sentry_apps/api/serializers/test_app_platform_event.py) computes its value.                              | No vector                               |
| `gmail-pubsub`                                      | [Push authentication](https://docs.cloud.google.com/pubsub/docs/authenticate-push-subscriptions) shows one full token. Its header and claims decode to the published values. It expired in 2019. The page names no public key and none was looked up, so the signature was not checked.                                 | Claims reproduce, signature not checked |
| ClickUp                                             | [Signature](https://developer.clickup.com/docs/webhooksignature) shows a key, a body and a value of 27 digits. A SHA-256 value has 64, and the first 27 digits differ for the compact and the indented body.                                                                                                            | Published example does not reproduce    |
| Asana                                               | [Guide](https://developers.asana.com/docs/webhooks-guide) shows a handshake secret. The older [API metadata](https://github.com/Asana/asana-api-meta/blob/master/src/resources/webhook.yaml) shows a signature with a body. The two do not fit in five encodings of the body.                                           | Published values do not reproduce       |
| `zoom`                                              | [Webhooks](https://developers.zoom.us/docs/api/webhooks/) shows a signature of 61 characters with an `s` in it, and a URL validation pair without the key.                                                                                                                                                              | No usable vector                        |
| Intercom                                            | [Model reference](https://developers.intercom.com/docs/references/2.14/webhooks/webhook-models) shows a signature and a body without the key.                                                                                                                                                                           | No vector                               |
| `trello`, `dropbox`, `vercel`, Airtable             | [Trello](https://developer.atlassian.com/cloud/trello/guides/rest-api/webhooks/), [Dropbox](https://docs.dropboxapi.com/dropbox-api/docs/webhooks), [Vercel](https://vercel.com/docs/webhooks/webhooks-api) and [Airtable](https://airtable.com/developers/web/api/webhooks-overview) describe the bytes and show code. | No vector                               |
| Datadog, Cloudflare, Hugging Face, Supabase, Zapier | The [review above](#events) found a custom header with a fixed value. It signs nothing.                                                                                                                                                                                                                                 | No signature, not offered               |

### Shared tokens without a signature

`gitlab` and `google-channel` compare a header with a stored token. There is no digest to reproduce,
so the published header lists are the whole example. GitLab lists `X-Gitlab-Token` and
`X-Gitlab-Event-UUID` in [delivery
headers](https://docs.gitlab.com/user/project/integrations/webhooks/). Google lists
`X-Goog-Channel-Token` and `X-Goog-Message-Number` in [push
notifications](https://developers.google.com/workspace/calendar/api/guides/push), says that the
message has no body, and says that message numbers grow but are not consecutive.

GitLab no longer recommends that token for new webhooks. Version 19.0 added a signing token,
generally available in 19.1. The delivery then follows Standard Webhooks with `webhook-id`,
`webhook-timestamp` and `webhook-signature`, so the `standard` vectors above cover it. The [project
hooks API](https://docs.gitlab.com/api/project_webhooks/) accepts `signing_token` as `whsec_` plus
base64 of 32 bytes and never returns it. GitLab's own example value is a placeholder.

### Telegram long polling

- The [Bot API](https://core.telegram.org/bots/api) 10.5 of 2026-11-22 says that `getUpdates` does
  not work while a webhook is set, and that updates are kept for at most 24 hours. It says nothing
  about two pollers.
- The [public
  server](https://github.com/tdlib/telegram-bot-api/blob/master/telegram-bot-api/Client.cpp) 10.5
  answers the older poll with 409 and "Conflict: terminated by other getUpdates request; make sure
  that only one bot instance is running". A webhook gives 409 with "can't use getUpdates method
  while webhook is active". A second conflict within three seconds is answered three seconds later.
  The newer waiting poll wins, so two pollers end each other in turn.
- A 409 is therefore no proof of a bad token. The bridge must slow down and show the account as in
  use elsewhere. Match the status code, not the text.
- Flood control returns `parameters.retry_after` in seconds. A bot downloads files up to 20 MB. A
  message has 1–4,096 characters after parsing. `getMe` returns `can_read_all_group_messages`, which
  tells whether privacy mode is off.
- `reply_to_message_id` is no longer in the document. A reply uses `reply_parameters`.

### Discord Gateway

From [Gateway](https://docs.discord.com/developers/events/gateway),
[Gateway events](https://docs.discord.com/developers/events/gateway-events) and
[close codes](https://docs.discord.com/developers/topics/opcodes-and-status-codes), API version 10.

- Wait `heartbeat_interval` times a random value from 0 to 1 before the first heartbeat, then send
  one per interval. With no acknowledgement by the next one, close with a code other than 1000 or
  1001 and resume. Those two codes end the session.
- Resume with `session_id`, `resume_gateway_url` and the last sequence number after opcode 7, after
  opcode 9 with `d: true`, after a drop without a code, and after a code that allows it. Otherwise
  identify again.
- Do not reconnect after 4004, 4010, 4011, 4012, 4013 or 4014. They need the user. 4014 means that a
  privileged intent is not enabled. 4007 and 4009 start a new session.
- 1,000 identifies per 24 hours. Going over ends every session, resets the bot token and mails the
  owner. Resumes do not count. Send at most 120 events per connection per minute, each up to 4,096
  bytes.
- Intents: `GUILD_MESSAGES` 1 << 9, `DIRECT_MESSAGES` 1 << 12, `MESSAGE_CONTENT` 1 << 15. Without
  the last one a bot still reads direct messages and messages that mention it.
- Several sessions with the same shard numbers are allowed, so two receivers do not end each other
  as they do on Telegram. The old wait of one to five seconds after opcode 9 is not in the current
  pages.

### WhatsApp

- [Endpoint
  setup](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/create-webhook-endpoint)
  sends GET with `hub.mode=subscribe`, `hub.challenge` and `hub.verify_token`. Compare the token,
  then answer 200 with the challenge. The page shows a sample digest without its key.
- [Webhooks
  overview](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/overview)
  allows payloads up to 3 MB. A batch holds up to 1,000 updates. Meta retries for up to 7 days,
  repeats deliveries and does not keep their order. `timestamp` has a resolution of one second.
- A message or call from the user opens or renews a [24-hour
  window](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages).
  Outside it only an approved template is allowed. The [error
  codes](https://developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes)
  are 131047 for a closed window, 132000 for a wrong number of parameters, 132001 for a missing or
  unapproved template or language, 132015 for a paused and 132016 for a disabled one.
- A
  [template](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/overview)
  is a name plus a language code, in the category authentication, marketing or utility. Only status
  `APPROVED` can be sent, so the choice in the drawer needs both name and language and can stop
  working.

### Differences from the specification

1. L18 §5.5 gives `gitlab` only the shared token. A new hook on 19.1 or later can use `standard`
   with a token that Koda creates.
2. L18 §5.5 limits a body to 256 KiB, at most 1 MiB. A WhatsApp batch can be larger. It would get
   413 at every retry, and WhatsApp has no poll path.
3. L18 §5.14 named `reply_to_message_id`. It now names `reply_parameters`.
4. L18 §5.7.1 lists five vendors on a custom header with the `standard` or `koda` scheme. A fixed
   header cannot carry either signature.

## Host grants

No record establishes all three requirements for automated family revocation.
M10 needs a controlled desktop and host, the same client and user, and an
issuer permitting concurrent grants. Rotate the host refresh token, revoke
using its initial token and verify both that the current host family stops
working and that desktop refresh succeeds. An HTTP success alone is insufficient.
[Google](google-drive.md) warns of project-wide effects. [Linear](linear.md)
warns an old token may fail to revoke. [Dropbox](dropbox.md) documents an
access-token operation. Keep manual revocation or copy rotation distinct from
endpoint proof under [ADR 0088](../../adr/0088-host-grant-custody.md).

## Local metadata generation

The [operator command](../../../scripts/oauth-client.ts) in `607cbcc0`
returned exit status 2 with no project URL or with an unexpected argument.
The [fixture](../../../test/fixtures/oauth-client.test.ts) checks absence,
invalid configuration, exact redirects, host changes and refusal to overwrite.
A linked checkout first returned success without running the command. Resolving
the entry path made that control reject the unexpected argument as required.

A separate local test used a reserved test origin in an isolated copy. One
invocation produced exactly three loopback redirects. A second returned
status 1 and the file digest stayed the same. The project constant is still
unset. Deployment, issuer acceptance and sign-in with real accounts remain
external checks.

## Manual accounts

[M25](../../testing/manual-checklist.md) remains unrun. M11 needs approved
Google, Dropbox, Trello, Zoom, Shopify development store, Vercel, Bitbucket,
Discord bot and WhatsApp test accounts plus an isolated Postgres TLS endpoint.
Record a read, a reversible write, cleanup and the observed effect of disconnect
for each. An installation guide or local credential deletion cannot confirm
vendor revocation.
