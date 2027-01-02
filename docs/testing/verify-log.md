# Verification log

One entry per verification marker checked (L28 §1, §5.9 item 7): the marker, the document and line
it sits on, the evidence, and the result. Newest milestone first; within a milestone, items in the
order of their list. "Verified (package)" means checked against the pinned package source and
exercised by a test through provider-net's funnel against the fake provider server; it says what
Koda sends and parses, not what a vendor answers today. Items that need a live vendor stay open
until the opt-in smoke run (L28 §5.8, `pnpm test:smoke`).

## Marker index

This table links current source lines to the observations below. A package check leaves the
corresponding live vendor behaviour open where stated. Each unavailable check names its blocker.

| Marker    | Location | Evidence                                                        | Result                                                                                                                                                         |
| --------- | -------- | --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| m3-verify | L03:1583 | [Anchor handoff](../plan/m3-integration-owed.md)                | Not verifiable here. The addon is built for macOS (R5627). A real Keychain runs only in the CI job `helpers-macos`, and a signed app needs a Mac of the owner. |
| m2-verify | L04:575  | [Catalogue snapshot](../../src/core/catalogue/snapshot.test.ts) | Verified against the models.dev snapshot in M2 item 1.                                                                                                         |
| m2-verify | L04:668  | [Provider listing](../../src/core/provider-net/listing.test.ts) | Verified against the fake server. A live probe needs vendor accounts.                                                                                          |
| m2-verify | L04:720  | [Provider options](../../src/core/provider-net/sdk.test.ts)     | Verified in pinned SDK payloads. A live request needs vendor accounts.                                                                                         |
| m2-verify | L04:778  | [Local endpoints](../../src/core/provider-net/local.test.ts)    | Verified offline. Whether a live Ollama honours the think option needs a running model.                                                                        |
| m2-verify | L04:1032 | [Error mapping](../../src/core/provider-net/error-map.test.ts)  | Verified against fixtures. Live headers and error responses need vendor accounts.                                                                              |
| m2-verify | L04:1087 | [OpenRouter probe](../../src/core/provider-net/local.test.ts)   | Verified package cost parsing in M2 item 6. A live limits probe needs an OpenRouter account.                                                                   |
| m2-verify | L21:291  | [TTL split](../../src/core/provider-net/one-shot.test.ts)       | Verified against the pinned Anthropic package in M2 item 8.                                                                                                    |

## M10

The markers of M10 are gone from L24b, because each one now has an answer and the text says it. The
job `ssh-windows` runs against the OpenSSH Server of a hosted Windows, and `ssh` against OpenSSH 8.4
in a container.

| Subject                                                          | Evidence                                                                                                               | Result                                                                                                                                                             |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A terminal on a host reads its first script as it is (L24b §5.6) | [Supervisor over OpenSSH](../../src/core/workspace/ssh/supervisor.ssh.ts), R5315, R5354                                | Verified on Debian 11 and Alpine. A shell with an editor of its own needed a change.                                                                               |
| How a command leaves the connection on Windows (L24b §5.30)      | [Driver on Windows](../../src/core/hosts/windows/driver.ssh-win.ts), [note](../research/spikes/windows-host.md), R5295 | The job of Win32-OpenSSH lets a process leave it. A normal user may not register the task that runs without a login and may not reach WMI (R5578).                 |
| Short 8.3 names on both tiers (L24b §5.30)                       | [Driver on Windows](../../src/core/hosts/windows/driver.ssh-win.ts)                                                    | The answer for the short name of a folder is its long name.                                                                                                        |
| No crash dump of a Core on Windows (L24b §5.30)                  | R5076                                                                                                                  | Not done. The exclusion would change every `node.exe` of the user. The host card says so.                                                                          |
| A socket with a path between the desktop and a Core on Windows   | [Core on Windows](../../src/core/api/compose/m10-core.ssh-win.ts), R5070                                               | Not possible from Node. The port with the challenge of the link is the only way there.                                                                             |
| Forwarding of a socket with a path by Win32-OpenSSH (L24b §5.31) | [Probe](../../src/core/hosts/probe/probe.ts)                                                                           | Asked on every host at its first connection, so nothing depends on a general answer.                                                                               |
| The attestation of the archives of `uv` (L29 §5.10)              | [Release notes of `uv`](https://github.com/astral-sh/uv/releases), [steps](../../scripts/package/publish)              | The vendor writes in the notes of each release that its archives have an attestation and gives the same command. The first real call is that of the first release. |

## M9

The markers of M9 are gone from L23. What needs a real desktop is in the notes and in the
[manual checklist](manual-checklist.md).

| Subject                                         | Evidence                                              | Result                                                                                                                 |
| ----------------------------------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| WebRTC stays behind the proxy (L23 §5.1)        | [Note](../research/spikes/browser-channels-webrtc.md) | Verified in Chromium 159: the preference and one of the two switches each work alone. Not verified in Chrome and Edge. |
| Injected events and the idle time (L23 §5.7)    | [X11 note](../research/spikes/desktop-driver-x11.md)  | X11 counts them. Not measured on macOS, Windows and Wayland.                                                           |
| How late the portal reports an event (L23 §5.4) | [Wayland note](../research/spikes/wayland-portal.md)  | Not measured. It needs GNOME or KDE Plasma.                                                                            |

## M7

Wave 0 on 2026-12-29 read public documentation and public source files. No vendor API was called and
no account was used. The
[record](../research/integrations/verification.md#event-signatures-and-bridges-2026-12-29) holds
version, source, reproduction and limits. The rows of the ten M5 markers below that name M7 stay in
their place and state what is still open.

Three kinds of evidence stay apart (R4111). A published example is the vendor's own key, body and
value, recomputed with `node:crypto`. A synthetic digest uses a made-up key and proves the algorithm
only. An account observation is a delivery received from an owner account. There are none of the
last kind.

| Subject                                                                                                            | Kind of evidence                                                                                               | Result                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `standard`, `github`, `slack`, `stripe`, `jira`, `bitbucket`, `shopify`, `whatsapp`, Notion, HubSpot v3, PagerDuty | [Published examples](../research/integrations/verification.md#event-signatures-and-bridges-2026-12-29)         | Reproduced. Twelve examples match and each one fails after a change of one bit.                                          |
| `koda`                                                                                                             | Koda's own scheme                                                                                              | It has the form of Stripe's. The Stripe example covers the calculation.                                                  |
| `linear`, `sentry`, `zoom`, `trello`, `dropbox`, `vercel`, Intercom, Airtable                                      | [Synthetic digests](../research/integrations/verification.md#events)                                           | No usable vendor example. New subscriptions poll.                                                                        |
| ClickUp, Asana                                                                                                     | [Published values](../research/integrations/verification.md#event-signatures-and-bridges-2026-12-29)           | They do not reproduce. New subscriptions poll.                                                                           |
| `gmail-pubsub`                                                                                                     | [Published token](../research/integrations/verification.md#event-signatures-and-bridges-2026-12-29)            | The claims decode as documented. The page names no public key, so the signature was not checked. New subscriptions poll. |
| `gitlab`, `google-channel`                                                                                         | [Published headers](../research/integrations/verification.md#event-signatures-and-bridges-2026-12-29)          | A shared token without a signature. GitLab's newer signing token follows `standard`.                                     |
| Datadog, Cloudflare, Hugging Face, Supabase, Zapier                                                                | [Review](../research/integrations/verification.md#events)                                                      | A fixed header and no signature. Not offered.                                                                            |
| Telegram long polling                                                                                              | [Document and server source](../research/integrations/verification.md#event-signatures-and-bridges-2026-12-29) | Two pollers of one bot end each other with 409. Only the source says so.                                                 |
| Discord Gateway                                                                                                    | [Documents](../research/integrations/verification.md#event-signatures-and-bridges-2026-12-29)                  | Heartbeat, resume, close codes, identify limit and intents recorded for version 10.                                      |
| WhatsApp challenge, window and templates                                                                           | [Documents](../research/integrations/verification.md#event-signatures-and-bridges-2026-12-29)                  | Recorded. A payload can reach 3 MB, above the listener limit.                                                            |

## M6

Checks on 2026-12-17 distinguish the vendor contract, isolated executable probes
and application coverage. The [runtime checks](../research/runtimes/verification.md),
[PTY observations](../research/runtimes/pty.md) and
[forge notes](../research/integrations/forge-code.md) cover related decisions.

| Marker    | Location | Evidence                                                              | Result                                                                                                                                                                                 | At 60df5345 |
| --------- | -------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| m6-verify | L08:1434 | [Transport](../research/git/verification.md)                          | Verified in source. Git 2.39 and 2.56 source read the environment override first. The repository-local proxy setting also blocks network dispatch.                                     | L08:1341    |
| m6-verify | L08:1448 | [Recursion](../research/git/verification.md)                          | Verified by execution. Six repositories reproduced exit 129 for the unsupported worktree flag. All six passed with the configuration override and no nested checkout.                  | L08:1355    |
| m6-verify | L08:1454 | [Configuration reference](../research/git/verification.md)            | Verified against the local snapshot. Cross-checked help names and the released documentation against the classified snapshot. The reference describes policy, not a live network test. | L08:1361    |
| m6-verify | L08:1505 | [Merge drivers](../research/git/verification.md)                      | Verified by execution. The merge-file fallback produced conflict markers and retained the stash in all six cases.                                                                      | L08:1404    |
| m6-verify | L08:1851 | [Configuration reference](../research/git/verification.md)            | Verified against the local snapshot. The independent list covers 261 names and patterns. Exercise policy completeness with a synthetic missing command.                                | L08:1706    |
| m6-verify | L08:1923 | [Git and LFS](../research/git/verification.md)                        | Verified reference on Git 2.56.1, with local controls on 2.39.5 and 2.54.0. The newest build had no curl.                                                                              | L08:1774    |
| m6-verify | L20:1071 | [Pull requests and forks](../research/integrations/bitbucket-code.md) | Verified in vendor documentation. The Cloud API documents the draft flag separately from lifecycle state. No live account used.                                                        | L20:742     |
| m6-verify | L20:1079 | [Credentials and scopes](../research/integrations/bitbucket-code.md)  | Verified in vendor documentation. OAuth uses x-token-auth. Scoped API tokens support x-bitbucket-api-token-auth. Live pushes require an owner account.                                 | L20:750     |
| m6-verify | L28:282  | [Configuration reference](../research/git/verification.md)            | Verified against the local snapshot. The fixture inventory is pinned to 2.56.1. The bundled name list omits the empty line and the help footer.                                        | L28:249     |

## M5

The [evidence review](../research/integrations/verification.md) distinguishes public
observations on 2026-12-16 from offline checks and outstanding live work.
The last column preserves the original marker locations before specification edits.
Of 71 source lines, 70 are distinct gate locations. Coverage ignores the fenced
L16 gate type, shown as a code literal in the Marker column, and counts both
Trello mentions at a single location. They share one authorization record.

| Marker      | Location | Evidence                                                                                     | Result                                                                                                                          | At 3a4da74e |
| ----------- | -------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| m5-verify   | L13:235  | [Notion](../research/integrations/notion.md)                                                 | Verified documented notion-search and notion-fetch. Descendant access needs workspace consent.                                  | L13:228     |
| m5-verify   | L13:236  | [Confluence](../research/integrations/confluence.md)                                         | Verified documented searchConfluence and getConfluenceContent on v2. Check the tenant tool filter.                              | L13:229     |
| m5-verify   | L13:246  | [Knowledge reads](../research/integrations/verification.md#knowledge-reads)                  | Verified the two documented tool pairs. M5 must recheck the authorized listing per account.                                     | L13:239     |
| m5-verify   | L13:248  | [Knowledge reads](../research/integrations/verification.md#knowledge-reads)                  | Verified the names against the cited guides. Tool availability can change on reconnect.                                         | L13:240     |
| m5-verify   | L13:293  | [Knowledge reads](../research/integrations/verification.md#knowledge-reads)                  | Verified documented file and cursor fields. M6 must test exports, redirects and resets.                                         | L13:257     |
| m5-verify   | L13:1092 | [Knowledge reads](../research/integrations/verification.md#knowledge-reads)                  | Verified the five source records. M6 still needs controlled native accounts.                                                    | L13:1021    |
| m5-verify   | L16:31   | [M7 check](../research/integrations/verification.md#event-signatures-and-bridges-2026-12-29) | Not verifiable here. Published signing examples reproduce. Event scopes need an account per source.                             | L16:31      |
| `m5-verify` | L16:96   | [Catalogue](../research/integrations/verification.md#catalogue)                              | Verified the catalogue metadata is separate from account checks. A public probe grants no access.                               | L16:83      |
| m5-verify   | L16:249  | [Host grants](../research/integrations/verification.md#host-grants)                          | Not verifiable here. No controlled grant pair proves independent family revocation.                                             | L16:207     |
| m5-verify   | L16:549  | [Public discovery](../research/integrations/discovery.md)                                    | Verified the public snapshot distinguishes responses from account access.                                                       | L16:361     |
| m5-verify   | L16:552  | [Public discovery](../research/integrations/discovery.md)                                    | Verified 92 recorded GET outcomes. Guides and metadata alone cannot confirm sign-in.                                            | L16:364     |
| m5-verify   | L16:615  | [Linear](../research/integrations/linear.md)                                                 | Verified matching resource and issuer, S256 and DCR. Key permissions need a workspace.                                          | L16:401     |
| m5-verify   | L16:616  | [Jira](../research/integrations/jira.md)                                                     | Verified v2 resource discovery. Tenant consent and Jira-only access need an installation.                                       | L16:402     |
| m5-verify   | L16:617  | [Confluence](../research/integrations/confluence.md)                                         | Verified the shared v2 endpoint. Separate product consent needs a tenant.                                                       | L16:403     |
| m5-verify   | L16:618  | [Slack](../research/integrations/slack.md)                                                   | Not verifiable here. Slack documents confidential OAuth. A pasted user token needs an installed app.                            | L16:404     |
| m5-verify   | L16:619  | [Notion](../research/integrations/notion.md)                                                 | Verified public registration metadata and documented rotation. No grant was refreshed.                                          | L16:405     |
| m5-verify   | L16:620  | [Figma](../research/integrations/figma.md)                                                   | Verified the documented desktop loopback route. An enabled Dev Mode session is required.                                        | L16:406     |
| m5-verify   | L16:621  | [Sentry](../research/integrations/sentry.md)                                                 | Verified public issuer binding and the documented alternate Sentry-Bearer scheme.                                               | L16:407     |
| m5-verify   | L16:622  | [Stripe](../research/integrations/stripe.md)                                                 | Verified public DCR and the documented agent key route. Ordinary restricted keys face a cutoff.                                 | L16:408     |
| m5-verify   | L16:624  | [Supabase](../research/integrations/supabase.md)                                             | Verified advertised DCR. Public-client admission and project-specific access need consent.                                      | L16:410     |
| m5-verify   | L16:625  | [Cloudflare](../research/integrations/cloudflare.md)                                         | Verified metadata for the three deprecated servers. Check permissions separately on the replacement.                            | L16:411     |
| m5-verify   | L16:626  | [Datadog](../research/integrations/datadog.md)                                               | Verified US1 registration metadata. Other sites and scoped token access need regional checks.                                   | L16:412     |
| m5-verify   | L16:627  | [Hugging Face](../research/integrations/hugging-face.md)                                     | Verified header support and the documented Bearer path. An unauthenticated GET returned 405.                                    | L16:413     |
| m5-verify   | L16:628  | [Docker](../research/integrations/docker.md)                                                 | Verified the documented stdio gateway command. Desktop installation and tool secrets were absent.                               | L16:414     |
| m5-verify   | L16:629  | [Asana](../research/integrations/asana.md)                                                   | Verified the documented pre-registered app and S256 requirement. Test exact callbacks with an app.                              | L16:415     |
| m5-verify   | L16:630  | [ClickUp](../research/integrations/clickup.md)                                               | Verified documented PKCE and registration. API access under an MCP grant remains unknown.                                       | L16:416     |
| m5-verify   | L16:631  | [Airtable](../research/integrations/airtable.md)                                             | Verified advertised DCR and documented PAT access. Base permissions require consent.                                            | L16:417     |
| m5-verify   | L16:632  | [Intercom](../research/integrations/intercom.md)                                             | Verified US MCP documentation. M6 needs regional tenants to check EU and AU REST.                                               | L16:418     |
| m5-verify   | L16:633  | [PagerDuty](../research/integrations/pagerduty.md)                                           | Verified documented site choices. Administrator approval is needed for eligible MCP clients.                                    | L16:419     |
| m5-verify   | L16:634  | [MongoDB](../research/integrations/mongodb.md)                                               | Verified npm version 3.6.0 against the catalogue. No artifact or database was exercised.                                        | L16:420     |
| m5-verify   | L16:635  | [Redis](../research/integrations/redis.md)                                                   | Verified PyPI version 0.5.1 against the catalogue. URL-only configuration still needs a runtime.                                | L16:421     |
| m5-verify   | L16:636  | [HubSpot](../research/integrations/hubspot.md)                                               | Verified the documented custom MCP app and PKCE. Loopback admission needs app registration.                                     | L16:422     |
| m5-verify   | L16:637  | [Zapier](../research/integrations/zapier.md)                                                 | Verified public registration metadata. A personal URL needs an owner-configured server.                                         | L16:423     |
| m5-verify   | L16:638  | [Vercel](../research/integrations/vercel.md)                                                 | Verified documented CIMD and advertised DCR. Registration and native token expiry need an account.                              | L16:424     |
| m5-verify   | L16:639  | [Gmail](../research/integrations/gmail.md)                                                   | Verified Google issuer and Desktop OAuth requirements. App review depends on scopes and data flow.                              | L16:425     |
| m5-verify   | L16:640  | [Google Calendar](../research/integrations/google-calendar.md)                               | Verified registered-client requirement and sync token fields. Tenant consent remains open.                                      | L16:426     |
| m5-verify   | L16:641  | [Google Drive](../research/integrations/google-drive.md)                                     | Verified documented picker and full-read scopes. Restricted access requires separate review.                                    | L16:427     |
| m5-verify   | L16:642  | [YouTube](../research/integrations/youtube.md)                                               | Verified the public-data key alternative. Private reads and captions need authorized scopes.                                    | L16:428     |
| m5-verify   | L16:643  | [Discord](../research/integrations/discord.md)                                               | Verified documented intents, resume and close codes on 2026-12-29. Privileged access needs an installed bot.                    | L16:429     |
| m5-verify   | L16:644  | [WhatsApp Business Cloud API](../research/integrations/whatsapp.md)                          | Verified the system user route, challenge, window and templates. Expiry and delivery need an app and a test number.             | L16:430     |
| m5-verify   | L16:646  | [Bitbucket Cloud](../research/integrations/bitbucket.md)                                     | Verified documented Atlassian v2 and native options. M6 needs a registered consumer for OAuth.                                  | L16:432     |
| m5-verify   | L16:647  | [Trello](../research/integrations/trello.md)                                                 | Verified the public metadata of the official server and its registration at the issuer of Atlassian. A real sign-in stays open. | L16:433     |
| m5-verify   | L16:648  | [Dropbox](../research/integrations/dropbox.md)                                               | Verified public PKCE and offline access documentation. Production approval needs an app.                                        | L16:434     |
| m5-verify   | L16:649  | [Microsoft Graph](../research/integrations/microsoft.md)                                     | Verified documented delegated Graph scopes. Tenant consent and download destinations remain open.                               | L16:435     |
| m5-verify   | L16:650  | [Zoom](../research/integrations/zoom.md)                                                     | Verified manual MCP registration and native grant options. An eligible account is required.                                     | L16:436     |
| m5-verify   | L16:651  | [Shopify](../research/integrations/shopify.md)                                               | Verified documented same-organization credentials. Static token lifetime cannot be assumed.                                     | L16:437     |
| m5-verify   | L16:1182 | [Host grants](../research/integrations/verification.md#host-grants)                          | Not verifiable here. Concurrent grants need the same user and client on two installations.                                      | L16:665     |
| m5-verify   | L16:1203 | [Host grants](../research/integrations/verification.md#host-grants)                          | Not verifiable here. An advertised endpoint cannot prove superseded-token effects.                                              | L16:686     |
| m5-verify   | L16:1402 | [M7 check](../research/integrations/verification.md#event-signatures-and-bridges-2026-12-29) | Verified per-source documentation and eleven signing schemes. Event fields need authenticated intake.                           | L16:801     |
| m5-verify   | L16:1422 | [Events](../research/integrations/verification.md#events)                                    | Not verifiable here. Delivery vectors, quotas and token audiences need controlled source accounts.                              | L16:813     |
| m5-verify   | L16:1451 | [Events](../research/integrations/verification.md#events)                                    | Not verifiable here. M7 needs real subscriptions to confirm cursor and deduplication behaviour.                                 | L16:842     |
| m5-verify   | L16:1639 | [Catalogue](../research/integrations/verification.md#catalogue)                              | Verified all 39 account entries have dated evidence. Webhooks is a destination link.                                            | L16:959     |
| m5-verify   | L16:1668 | [Catalogue](../research/integrations/verification.md#catalogue)                              | Not verifiable here. Offline drift tests cannot prove a scheduled run, issue creation or release.                               | L16:988     |
| m5-verify   | L16:1820 | [M7 check](../research/integrations/verification.md#event-signatures-and-bridges-2026-12-29) | Verified the source inventory and the bridge rules. Delivery and attachments need test accounts.                                | L16:1102    |
| m5-verify   | L16:1878 | [Host grants](../research/integrations/verification.md#host-grants)                          | Not verifiable here. M10 must test family invalidation and surviving desktop access after rotation.                             | L16:1153    |
| m5-verify   | L16:1884 | [Knowledge reads](../research/integrations/verification.md#knowledge-reads)                  | Verified documented search, fetch and native read fields. Runtime access remains account-specific.                              | L16:1159    |
| m5-verify   | L17:792  | [Task sync](../research/integrations/verification.md#task-sync)                              | Verified both published comment inputs. M7 needs lost-response and recovery tests.                                              | L17:720     |
| m5-verify   | L17:892  | [Task sync](../research/integrations/verification.md#task-sync)                              | Verified documented Linear and Jira read tools. Authorized response schemas remain open.                                        | L17:801     |
| m5-verify   | L17:1311 | [Task sync](../research/integrations/verification.md#task-sync)                              | Verified the optional Linear id and Jira properties fields. Live retry safety remains open.                                     | L17:1203    |
| m5-verify   | L18:846  | [Events](../research/integrations/verification.md#events)                                    | Verified which examples sign a timestamp. Koda reservation lifetimes are local policy.                                          | L18:780     |
| m5-verify   | L18:1046 | [Events](../research/integrations/verification.md#events)                                    | Verified synthetic digest encodings. Static channel tokens require a separate replay check.                                     | L18:957     |
| m5-verify   | L18:1065 | [Events](../research/integrations/verification.md#events)                                    | Not verifiable here. No vendor delivery or recurring signature check was available.                                             | L18:971     |
| m5-verify   | L18:1109 | [M7 check](../research/integrations/verification.md#event-signatures-and-bridges-2026-12-29) | Not verifiable here. Header names and signed bytes are recorded. Permissions and retries need accounts.                         | L18:1001    |
| m5-verify   | L18:1139 | [Events](../research/integrations/verification.md#events)                                    | Not verifiable here. Available event types depend on installed scopes and subscription plans.                                   | L18:1027    |
| m5-verify   | L18:1166 | [Events](../research/integrations/verification.md#events)                                    | Verified documented examples of cursors and retention. Unpublished limits require live subscriptions.                           | L18:1051    |
| m5-verify   | L18:1204 | [Events](../research/integrations/verification.md#events)                                    | Not verifiable here. No authorized MCP token was presented to a separate API.                                                   | L18:1083    |
| m5-verify   | L18:1248 | [Events](../research/integrations/verification.md#events)                                    | Verified documented retry differences. Recovery past vendor retention is unproven.                                              | L18:1120    |
| m5-verify   | L18:1293 | [Events](../research/integrations/verification.md#events)                                    | Not verifiable here. M7 needs real change histories to prove field-level versions.                                              | L18:1165    |
| m5-verify   | L18:1670 | [Events](../research/integrations/verification.md#events)                                    | Not verifiable here. Per-app and resource quotas do not guarantee two independent receivers.                                    | L18:1509    |
| m5-verify   | L18:2506 | [Events](../research/integrations/verification.md#events)                                    | Not verifiable here. M7 and M10 need concurrent registrations and receiver handover.                                            | L18:2280    |
| m5-verify   | L28:915  | [Manual accounts](../research/integrations/verification.md#manual-accounts)                  | Not verifiable here. M11 checklist M25 requires approved accounts and a TLS database.                                           | L28:679     |

## M4

### Runtime package checks

[Selection and registry records](../adr/0029-context-workers.md) and
[OCR language files](../adr/0005-ocr-engine.md). Verified on macOS arm64 in a disposable
checkout. A frozen offline install completed. All 18 runtime selections imported on Node
26.10.0. An in-memory better-sqlite3 database loaded sqlite-vec 0.1.9, inserted a
384-dimensional vector into a partition and returned that row for cosine nearest-neighbor
search at a distance within 1e-12 of zero. Sharp with libvips 8.18.8 encoded a generated
24-by-24 PNG and read its width. OfficeParser 8.9.0 parsed a synthetic Portuguese ODT
through `OfficeParser.parseOffice` and `ast.to('text')` both on Node 26.10.0 (below its
declared engine range) and Electron 45.7.0 in Node mode (24.23.0). See the
[OfficeParser API](https://github.com/harshankur/officeParser) for the 8.x conversion
method. This check did not measure throughput, memory or worker recovery.

The [converted multilingual E5 files](https://huggingface.co/Xenova/multilingual-e5-small/tree/761b726dd34fb83930e26aab4e9ac3899aa1fa78)
supply published large-file digests. The two
[OCR files](https://github.com/tesseract-ocr/tessdata_fast/tree/87416418657359cb625c412a48b6e1d6d41c29bd)
were hashed directly and checked against their Git blob IDs. No user profile was opened.

### Linux desktop images, 2026-12-16

The [Ubuntu job](https://github.com/ryan-mf-eloy/koda/actions/runs/49845883784)
on x64 picked a profile photo but saved no avatar. On Ubuntu 26.04.1 arm64
(GLib 2.88.0), the Core restarted on the same flow. An oriented JPEG upload
and a PNG artifact lost the desktop RPC connection too. An isolated Sharp
0.35.6 worker with a generated 40 × 60 image completed in Node and exited
with status 139 in Electron 45.7.0. On Debian 12 arm64 (GLib 2.74.6)
the latter emitted GObject assertions and completed. See [ADR 0053](../adr/0053-linux-image-workers.md)
for the library conflict and choice of backend.

A fresh offline Linux install resolved the locked Wasm binding. In an
isolated worker with that binding, the generated image tests completed
without mapping native libvips on Linux arm64 and on a translated x64
Debian runtime. On Ubuntu arm64 the Electron suite exercised the native
picker and persistence, oriented JPEG to PNG avatar and JPEG display copy
without EXIF, a TIFF upload, and PNG, JPEG, WebP, GIF, AVIF and transparent
SVG artifacts. It read back raster bytes and checked Core continuity.
These checks cover the unpackaged app. HEVC decoding, a signed installation
and memory use with a large photo library were not verified here.

**SVG follow-up (R551).** Two 200 × 120 fixtures used a white background,
dark text at (5, 40) and a 24 px font. On Ubuntu 26.04.1 arm64 the original
Wasm path drew zero dark pixels for both default and DejaVu Sans. Standalone
native Sharp drew 270 and 317. Converting text to outlines brought back 264 in
each fixture but removed an inline PNG. The in-memory canvas route produced
244 on both and retained the embedded raster. With a local image URL, the same
file present and absent produced identical rasters. These results apply to the
test inputs. They do not establish exact font metrics across operating systems.
The separate desktop test in `e2e/electron/media.electron.ts` initially found
zero light pixels in a colored label area. It passed after rendering the SVG
in the worker. The upload test compares the original bytes and two renditions,
then checks the embedded red image and dark text.

### Linux desktop worker latency, 2026-12-16

The production upload worker at `b1100d93` (same tree as `edb5dce5`) ran in
Electron 45.7.0 in Node mode inside offline Ubuntu 26.04.1 arm64 with 3 CPUs
and a 2,700 MiB limit, on an Apple M4 Pro with 48 GiB. `pnpm build` emitted
`out/main/upload-worker.js` with SHA-256
`0256a56e870d22f0c9e95bd7e240c99a7d3e9d601f6eba9955c3140543be7ac6`.
The development runtime can run a worker directly. Keep the packaged
`RunAsNode` fuse off.

In a fresh worker per input, use the production heap limits, no environment
variables and no arguments. Post one `inspect` request including its filename
then 21 `image` requests for `model-image` and one for `thumbnail`. Send the
original bytes each time, waiting for each response. Time with
`performance.now()` from worker creation for inspection and from before
`postMessage` for the rest. Verify JPEG, 4,000 × 3,000 at inspection,
2,048 × 1,536 and ≤5 MB for every model image, 320 × 240 for the thumbnail,
and no native libvips mapping. The first model conversion is separate.
Warm p95 is the 19th of 20 sorted samples. All times are in milliseconds.

| Source   | Cold inspection | First model | Warm median | Warm p95 | Maximum warm | Thumbnail |
| -------- | --------------: | ----------: | ----------: | -------: | -----------: | --------: |
| Plain    |          158.10 |       78.60 |       71.28 |    72.62 |        74.14 |      8.33 |
| Gradient |          183.49 |      127.28 |      120.64 |   130.31 |       139.30 |     43.38 |

Generate both fixtures as 4,000 × 3,000 raw RGB with Sharp 0.35.6 on Node.
Plain fills every byte with 255 and uses default JPEG settings. For the
gradient, visit pixels in row-major order from (0,0), starting with `r = 71`.
Before each pixel, set `r = (Math.imul(1664525, r) + 1013904223) >>> 0`.
Add `r >>> 27` to each of the floored channel values
`223*x/4000`, `223*y/3000`, `110*(1+Math.sin((x+y)/400))`. Use JPEG quality 90.
The file hashes (SHA-256) are
`179284fbdd845c85c06198f5c4b27cdc336cfa14688feec640837c62549cf082` and
`7dac4ca14f5abd42fdbe9bfca6fa80439902747eb38d3d2d415e0d9b5c7f427e`.

The same protocol after R551 at `3d3a7633` (same tree as `3083ade5`) used
worker SHA-256 `03249e3d0fae98841597ae7bfe16149bc4906812c504bec6bd363c668521a84b`.
The compiled worker refused a 60 MP SVG at both inspection and rendering.
It produced the model image, display image, thumbnail and avatar for the
in-budget fixture. A local listener saw its control connection and no
further connection during the probe.

| Source   | Cold inspection | First model | Warm median | Warm p95 | Maximum warm | Thumbnail |
| -------- | --------------: | ----------: | ----------: | -------: | -----------: | --------: |
| Plain    |          186.45 |       82.87 |       71.39 |    74.98 |        75.85 |      7.68 |
| Gradient |          205.75 |      133.97 |      120.84 |   122.95 |       122.98 |     42.18 |

Both worker samples met the 400 ms conversion target. These figures exclude
disk and database writes, a full desktop process, packaging and real photos.
Keep the separate end-to-end figures for the native backend below.

### Embedding dimensions

Checked the supplier documentation on 2026-12-16. The packaged catalogue snapshot contains
six embedding profiles. The output-token field is not a reliable vector width.

- [OpenAI embedding guide](https://developers.openai.com/api/docs/guides/embeddings)
  gives 1,536 dimensions for text-embedding-3-small and 3,072 for text-embedding-3-large.
  The [Ada release note](https://openai.com/index/new-and-improved-embedding-model/)
  gives 1,536 for text-embedding-ada-002.
- The [Gemini embedding guide](https://ai.google.dev/gemini-api/docs/embeddings) specifies
  3,072 dimensions by default for gemini-embedding-001 and gemini-embedding-2.
- The [Mistral model table](https://docs.mistral.ai/studio/search/search-toolkit/concepts/embedding-model)
  lists mistral-embed at 1,024 dimensions with cosine distance.

The catalogue snapshot test checks each merged profile. The provider transport tests use a
local HTTP server and check batch splitting, prefixes, dimensions, cardinality and usage.
The two recall thresholds are initial search policy. Quality calibration and authenticated
cloud requests have not been verified.

### Local inference

Run `pnpm build`, then `KODA_INFERENCE_PROBE=fetch pnpm exec vitest run --project smoke test/smoke/inference.smoke.ts`.
This opt-in test uses the production guarded downloader, verifies every hash and removes
its temporary cache. To run offline, set `KODA_INFERENCE_PROBE=offline` and point
`KODA_INFERENCE_CACHE` to an existing verified model cache. The input pages and batches
are generated by [the fixture](../../test/smoke/inference.smoke.ts) with no user content.
Only this smoke test is selected. It needs no provider credentials.

Measured 2026-12-16 on ARM64 with the production bundle and a verified offline cache.
Five embedding assets totaled 135,392,183 bytes. English and Portuguese recognition
data totaled 6,095,844 bytes (4,113,088 and 1,982,756 respectively, [ADR 0005](../adr/0005-ocr-engine.md)).
The fixture checks both languages on a generated 150 dpi page and the 384-value encoding
of a matched and an unrelated passage. Each process sends 40 warm queries followed by
10 batches of 64 short Portuguese passages with one concurrent query per batch, then
repeats the mixed test with one recognition per batch. Each row reports the median of
three separate processes. Latencies are milliseconds, throughput is passages per second.

| Machine and runtime                                          | Cold query | Warm p95 | Throughput | Concurrent query p95 | First OCR | With OCR throughput | With OCR query p95 | OCR p95 |
| ------------------------------------------------------------ | ---------: | -------: | ---------: | -------------------: | --------: | ------------------: | -----------------: | ------: |
| Apple M4 Pro, 14 CPUs, 48 GiB, Darwin 27.2.0, Node 26.10.0   |     602.85 |     2.75 |     660.57 |                14.92 |    285.95 |              657.28 |              15.42 |   49.45 |
| Same host, Linux 6.8.0 guest, 4 CPUs, 11.7 GiB, Node 24.24.0 |     651.07 |     4.23 |     554.03 |                21.35 |    316.08 |              539.75 |              19.29 |   54.89 |

Linux used an offline container with CPU affinity 0–3, checked by `availableParallelism()`.
The lowest four-CPU throughput was 507.04 against L11's 200 target. Concurrent query
p95 reached 26.96 at worst there. Before slicing, one Mac process measured 746.99
passages/s but an 87.24 ms query p95 under backfill. A 60-second OCR timeout is tested
separately with the injected clock. These tests exclude source parsing, persistence and
the rest of the run-start recall path. Windows inference was not measured.

**Open for M11 (L27).** Median RSS growth before OCR was 698.66 MB on the Mac and
546.69 MB on Linux. The median sampled whole-process peaks including OCR were 959.41 MB
and 916.96 MB. Both include the test runner, native allocations and JS heaps. These
measurements exceed the 250 MB worker allowance as a proxy. Reproduce with the command
above, isolate worker allocations, and remeasure before certifying the memory budget.

### Shared objects in repository reads, 2026-12-16 (R552)

The L13 AC 19 selection test exceeded 30 seconds during the second full
macOS check of `3083ade5`. The failure did not recur in a timed run of
that case alone or alongside the M4 composition and Git suites. Git
received 15,004 size requests and 5,001 content requests for three
distinct objects across the two revisions. The new assertions on
`cat-file` input lengths failed before the change. Counting distinct
objects within each batch reduces those totals to nine and three,
respectively, with the same five size batches, two content batches and
5,000 selected paths.

On macOS arm64, run `CI=1 pnpm exec vitest run --project node --reporter=verbose
src/core/code/tree.test.ts -t "bounds the whole"`, then repeat with
`src/core/code src/core/api/compose/m4-` instead of the file and title
filters. With up to eight workers, the case took 3,652 and 5,073 ms
before the change, 1,548 and 2,433 ms after it. The first pair included
per-command timing. Background load varied. The original timeout may
have had additional causes. A separate test puts nine references to a
1 MB blob into two batches and
checks that an altered byte in the second fails authentication.

### M4 memory and knowledge measurements, 2026-12-16

The reference revisions below identify the benchmark sources. The inference and R455 runs
preceded their commits. The logs do not attest a clean commit or the final integration tree.

**Memory (L11 §8, R493).** Measured the `6b1dc57d` runtime with the two test files
from `85a2c563`. The workload source SHA-256 is
`c74ebee121dfed8ad8171cb00637351f405460cb4d689f77043df826cf9e15e1`.
Run `pnpm build`, point `KODA_INFERENCE_CACHE` at the verified offline cache, set
`KODA_MEMORY_BENCH=local` and `CI=1` locally, then run
`pnpm exec vitest run --project node src/core/memory/workload.test.ts --reporter verbose`
three times in separate processes. The fixture refuses an absent cache or fallback to
a download, provider or lexical-only recall. The medians below supersede the earlier
single-platform synthetic timings at `29a5e29d`.

Both ARM64 environments used one Apple M4 Pro host. Darwin 27.2.0 used 14 CPUs,
48 GiB and Node 24.22.1. Linux 6.8.0-117-generic ran offline in Colima with affinity
0–3 (four CPUs verified), 11.7 GiB and Node 24.24.0. Timings are milliseconds.
A temporary SQLite database held 2,000 agent and 500 workspace notes. Backfill covers
asset checks, cold model startup, inference, vector persistence and space activation.
Each run committed all 2,500 local E5 vectors (384 floats each, 3,840,000 payload bytes)
in 39 batches of 64 plus four. Quota accounting used a test adapter.

| Platform | Backfill ms | Texts/s | First batch | First recall / warm p95 | Query encode p95 | Hybrid rank p95 | Worker KNN p95 | List 50 p95 | Remember p95 |
| -------- | ----------: | ------: | ----------: | ----------------------: | ---------------: | --------------: | -------------: | ----------: | -----------: |
| Darwin   |    3,745.08 |  667.54 |      775.12 |           103.82 / 7.74 |             2.55 |            4.30 |           2.50 |        1.97 |         1.36 |
| Linux    |    4,438.76 |  563.22 |      878.74 |            77.07 / 9.80 |             3.41 |            5.29 |           3.29 |        2.08 |         1.59 |

The first recall started with E5 loaded and a cold ranking reader. Ranking alone took
99.73 / 73.31 ms on that call. All 51 distinct queries reached the worker and returned
five entries with vector matches. Three Darwin and four Linux queries per run retained
lexical matches in the top five. Replay without FTS measured worker KNN. P95 excludes
the first sample and covers 50 reads or 19 pre-embedding writes. The separate synthetic
SQLite KNN p95 was 2.14 / 2.31 ms. All six runs met the warm recall (≤40 ms), KNN
(<5 ms), list (≤20 ms), remember (≤30 ms) and throughput (≥200 texts/s) targets.

Median process RSS in decimal MB before startup / after backfill / after recall was
292.60 / 997.56 / 970.57 on Darwin and 265.19 / 904.01 / 946.21 on Linux.
Median paired growth was **704.95 / 638.57 MB**, above the L27 allowance of 250 MB
as a proxy. This includes native allocations, the database, the runner and JS heaps.
The worker's own RSS remains unverified.

**Inference fixture identity (`e5958b45`).** See [Local inference](#local-inference)
for the offline command, sampling, throughput, OCR latency and RSS. The 64-passage
batch SHA-256 was `15e6dcd159a5004118a02c6d2ae12927c07416bccfd5d0e38c5f700fff246eba`.
The same bilingual SVG produced different 150 dpi PNG hashes on Darwin
(`754fd014e65c5e252822dc1d8eff14d4b552ec7a1f38b2b4ced3a7781386dc6a`) and Linux
(`36cc04a310875356acbeb88e1f3f36da6943376c28317e7718401ce235ea6e36`).
Both recognized both languages. [ADR 0005](../adr/0005-ocr-engine.md) records Apache-2.0
for the engine, WASM core and data, and separates archive sizes from downloaded bytes.
Four-CPU model throughput cleared 200 texts/s with and without OCR. The persisted workload above also includes startup and writes.

**Knowledge (L13 §8, R455, `a3804221`).** Run `pnpm build`, point
`KODA_INFERENCE_CACHE` at the verified offline cache, set `KODA_KNOWLEDGE_BENCH=accounted`
and run `pnpm exec vitest run --project node --silent=false --reporter=verbose src/core/knowledge/workload.test.ts`.
One process per ARM64 environment from [Local inference](#local-inference), Linux guest
pinned to CPUs 0–3. The illustrated 100-page PDF was 20,000,000 bytes, SHA-256
`93999a82c1fca2ab2e7cd09f12d0758044cc71c7fe041faff00cf41c4c910477`.
Cold ingestion included E5 startup, accounting and drain, excluding upload. Both indexed
103 chunks and 103 vectors of width 384, with at most 103 chunk inserts per batch and
64 passages per embedding request. Hybrid search used 100,000 chunks for one agent,
1,000 distinct encoded passages, one first query and 32 warm queries. Folder timing
used 5,000 unchanged Markdown files in text-only mode with test quota. All times in ms.

| Platform      |       PDF | Search first / median warm / p95 warm | Re-sync | PDF write max (16) | Initial folder write p95 / max (10,009) | Re-sync write max (9) |
| ------------- | --------: | ------------------------------------: | ------: | -----------------: | --------------------------------------: | --------------------: |
| Darwin 27.2.0 |  8,389.06 |                123.78 / 40.49 / 42.34 |  194.43 |               8.19 |                             0.12 / 8.98 |                  1.16 |
| Linux 6.8.0   | 10,593.49 |                133.54 / 54.84 / 57.41 |  247.94 |               8.77 |                             0.08 / 9.12 |                  1.19 |

PDF (≤30 s), warm search p95 (≤60 ms) and re-sync (≤3 s) met the numeric targets.
**Both runs missed the 8 ms per-write limit** on the PDF and initial folder import.
The slowest PDF writes were Darwin's chunk append and Linux's first eight-vector batch
(6.47 ms in commit). The R415 PDF maxima of 7.56 / 6.83 ms and initial folder maxima
of 4.39 / 13.61 ms in L13 §8 are earlier observations. Functional passes do not enforce
the timing budgets.

**After bounding chunk writes (R494, `044f7a0e`).** Repeated the same accounted
command, offline assets and fixture once per platform. Each ingestion added 103
chunks across four transactions (32, 32, 32 and 7). The slowest was the third on
both platforms. All times in the table are milliseconds.

| Platform      |       PDF | Max PDF write (19) | Prepare / commit in slowest append | First search / warm median / warm p95 | Re-sync | Initial folder write p95 / max (10,009) | Re-sync max (9) |
| ------------- | --------: | -----------------: | ---------------------------------: | ------------------------------------: | ------: | --------------------------------------: | --------------: |
| Darwin 27.2.0 |  8,558.80 |               6.27 |                        1.62 / 4.60 |                136.68 / 39.44 / 40.45 |  184.80 |                             0.11 / 4.96 |            1.10 |
| Linux 6.8.0   | 10,711.84 |               8.04 |                        1.77 / 6.22 |                118.91 / 54.09 / 59.24 |  406.81 |                             0.08 / 8.12 |            1.09 |

On Linux, the slowest append took 8.038 ms including setup. Its commit alone took
6.217 ms. Linux exceeded 8 ms on both the PDF and the initial folder import.
Each of 33 searches on each platform included lexical and vector matches. The p95
column excludes the first query. Sample sizes and the virtual CPU allocation limit
generalization to the reference machine.

**M11 follow-up.** Recheck transaction stalls and isolate worker memory on the
integrated build. Repeat the throughput and OCR runs on a physical four-core
machine and Windows. M8/M11 should reuse the same PDF during streaming and a report
query for L27 B14 (event-loop p99 ≤20 ms, maximum ≤50 ms).

### Local E5 worker RSS, 2026-12-16 (R506)

The minimal process **exceeded the 250 MB proxy before any backfill**. From worker
readiness to the first query, median paired RSS growth was 662.34 MB on Darwin
(range 660.46–666.98) and 476.10 MB on Linux (428.97–488.60). This step includes
integrity checks, runtime import, tokenizer and model loading and one inference.
It was the largest increase in all six runs. The eight warm queries and 2,500
passages together added a further median 150.73 / 104.90 MB from first query to
finish. V8 used heap in the worker grew from 21.39 / 14.86 MB at readiness to
194.83 / 186.44 MB at the first query. Those heap counters overlap RSS and do
not identify native, tokenizer or weight allocations individually.

| Platform                                            | Before |  Ready |  First |   Warm | 640 passages | 2,500 passages | After termination | Paired growth before → 2,500 |
| --------------------------------------------------- | -----: | -----: | -----: | -----: | -----------: | -------------: | ----------------: | ---------------------------: |
| Darwin 27.2.0 arm64, Node 24.22.1, 14 CPUs          |  85.48 | 121.37 | 783.71 | 784.04 |       859.68 |         937.57 |            916.91 |                       851.57 |
| Linux 6.8.0-117-generic arm64, Node 24.24.0, 4 CPUs |  70.91 | 111.82 | 587.65 | 554.89 |       621.34 |         687.83 |            571.31 |                       616.91 |

Values are medians of three fresh Node processes per platform, decimal MB.
Deltas use paired observations. Colima ran offline with affinity 0–3 on the
same M4 Pro as Darwin. Process RSS includes allocator retention, the Node host,
V8 and native libraries. The previous R493 deltas of 704.95 / 638.57 MB
included Vitest and SQLite. This experiment reproduces the overrun without
either, ranking or any writes. The workloads have different startup sequences
and allocator histories, so subtracting the two runs cannot price Core overhead.
No per-thread RSS, leak or packaged B13 verdict follows from these measurements.

Reproduce with Node 24, the [memory benchmark runtime](#m4-memory-and-knowledge-measurements-2026-12-16) (`6b1dc57d`, `pnpm build`),
the R506 probe (`7d04a1c1`) and `KODA_INFERENCE_CACHE` set to a verified offline cache.
Run `node --experimental-strip-types test/smoke/worker-rss.ts` three times.
The emitted worker entry SHA-256 was
`ef408caa9b0520a8f26e0f3a1c5c86aa8fe84ec3c813f1393953062ff4b4120e`.
Both hosts used Transformers.js 4.3.2, ONNX Runtime 1.30.0 and pinned q8 E5
(`f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193`).
A rejected empty request marks lazy readiness. The probe checks 384 finite
floats per reply for nine queries and 39 × 64 + 4 short passages in production
slices of eight. The JSON input SHA-256 was
`fe04869fec8dcbbc0a83a73392ae163d3064309020ae1f9b0e0233661fed6a09`.

### Prompt, skill and file measurements, 2026-12-16

Both runs used `09334f98` on an Apple M4 Pro. Darwin 27.2.0 had 14 logical CPUs,
48 GiB and Node 26.10.0. Linux 6.8.0-117-generic ran offline in Colima with four
CPUs, 11.7 GiB and Node 24.24.0. Both targets were ARM64. The Node project passed
65 tests per host. The SHA-256 of the seven test sources in command order followed
by `test/fixtures/timing.ts` and `test/fixtures/anthropic-prefix.ts`, concatenated
without separators, was `d97921679d2dbfe4ca129927ce72d298e2690168cde8e06367b9912e75b56c79`.

```sh
KODA_CONTEXT_PERF=1 KODA_SKILLS_PERF=1 CI=1 pnpm exec vitest run --project node \
  --maxWorkers=1 --reporter=verbose --silent=false \
  src/core/context/compaction/performance.test.ts src/core/skills/performance.test.ts \
  src/core/api/compose/runner-search.test.ts src/core/uploads/media-budget.test.ts \
  src/core/uploads/reconcile.test.ts src/core/artifacts/lifecycle.test.ts \
  src/core/api/compose/m4-recount.test.ts
```

Timings are milliseconds in the order **first / median / p95 / maximum**. The first
observation is excluded from the following n samples. Percentiles use nearest rank.
The first measurement is in a running process. Prompt assembly already froze one turn.
The prune fixture already checked the 997 eligible stubs. No model call is timed.

| Workload                                  |   n | Darwin                            | Linux                             | Target                    |
| ----------------------------------------- | --: | --------------------------------- | --------------------------------- | ------------------------- |
| L07 assembly, 1,000 messages              |  30 | 2.64 / 1.85 / 2.54 / 2.86         | 2.85 / 1.72 / 2.57 / 6.65         | p95 ≤20                   |
| Prune eligibility, 1,000 text attachments |  30 | 0.40 / 0.10 / 0.37 / 0.75         | 0.41 / 0.10 / 0.17 / 0.30         | ≤50                       |
| Context usage snapshot                    |  30 | 0.19 / 0.02 / 0.04 / 0.05         | 0.17 / 0.02 / 0.05 / 0.07         | p95 ≤5                    |
| Estimate 10 KiB                           |  30 | 0.22 / 0.20 / 0.21 / 0.22         | 0.20 / 0.16 / 0.23 / 0.29         | ≤1                        |
| Catch up 500 rows                         |  30 | 1.83 / 0.70 / 0.92 / 1.39         | 1.53 / 0.75 / 1.20 / 3.13         | p95 ≤10                   |
| L12 index, 600 skills                     | 100 | 4.17 / 0.52 / 0.70 / 2.31         | 7.06 / 0.59 / 0.82 / 3.84         | p95 ≤5                    |
| List all 600 in two pages                 | 100 | 0.94 / 0.41 / 0.51 / 1.86         | 1.06 / 0.43 / 0.54 / 2.75         | p95 ≤25                   |
| Materialize 50                            |  20 | 31.86 / 28.91 / 32.78 / 37.02     | 18.49 / 11.00 / 16.23 / 31.74     | p95 ≤150                  |
| Stage 20 MiB                              |  20 | 182.76 / 151.44 / 171.88 / 180.70 | 142.87 / 129.32 / 134.97 / 137.99 | p95 ≤1,000                |
| L14 Markdown thumbnail                    |  10 | 39.73 / 0.47 / 0.72 / 0.72        | 70.05 / 0.66 / 1.63 / 1.63        | ≤2,000 first, ≤150 cached |
| 2,000 artifacts, 100 per page             |  19 | 1.08 / 1.14 / 1.67 / 1.67         | 1.17 / 1.03 / 1.44 / 1.44         | ≤30 per page              |
| L10 recount, 501 files                    |  20 | 119.36 / 88.76 / 96.03 / 98.66    | 103.45 / 87.44 / 92.74 / 99.52    | concurrent reads          |

The L12 archive SHA-256 was `e464d87f3dc4b2ed4d6ad4d97acc00085ee89fde328a5489ae4a128fecbc3747`
on both platforms. The first Linux index lookup took 7.06 ms, above the 5 ms warm
p95 target. The materialization and staging timers exclude teardown. The output
walk overlapped a second client's read in 21 of 21 jobs on each host.

L07 AC 25 compared the fake HTTP provider's cache reads with the persisted ledger
on all three requests. The matched prefix and total input were 0/7,742, 7,742/7,820
and 7,820/7,898 on Darwin and 0/7,693, 7,693/7,771 and 7,771/7,849 on Linux.
All four later calls exceeded 98.9% against a 70% target. The fixture counts
serialized request blocks at explicit cache breakpoints. Actual vendor caching,
billing and eviction remain unverified.

The L14 media operations below are **single observations** from the verbose test
durations after setup. Source creation and the initial receipt precede the image
measurements. The 20 MB source was sparse and the JPEG was solid white. These
figures cannot establish a general p95 on arbitrary files.

| Operation                                                     | Darwin ms | Linux ms | Target ms           |
| ------------------------------------------------------------- | --------: | -------: | ------------------- |
| Grant and import 20,000,000 bytes                             |        24 |       27 | ≤300                |
| First model derivative, 4,000 × 3,000 pixels                  |        46 |       41 | ≤400                |
| Image thumbnail, first / cached                               |    17 / 1 |    8 / 1 | ≤2,000 / ≤150       |
| Native watch through discovery in the list                    |    537.05 |   518.63 | ≤1,000              |
| 100,000 blob reconciliation test, including seed and teardown |       777 |      702 | scan off the writer |

The watcher timer includes the edit, debounce and 10 ms polling. Reconciliation
changed an owner between scanning and applying the repair. The final set contained
99,999 references and the writer prepared no set-difference scan. The test checks
the repair path independently from the [packaged workload](../plan/m4-work-breakdown.md#53-later-producers-and-retests).

### Cost of a provider rebuild quote (R534 and R545)

On 2026-12-16, macOS arm64, Apple M4 Pro, 14 logical processors, 48 GiB,
Node 26.10.0. Use the following command from `64fe861d`. The benchmark uses
SQLite and the Core tokenizer. It performs no provider inference.

```sh
KODA_MEMORY_BENCH=provider pnpm exec vitest run --project node src/core/memory/workload.test.ts --reporter verbose -t "provider quote"
```

All ten estimates must report exactly 1,527,000 tokens. For each integer from
0 through 1,999, input is `passage: Harbor ` followed by its decimal index, a
newline and the trimmed result of repeating `A quiet harbor at dawn. ` 126 times.
The body alone has 756 tokens. SHA-256 over concatenated UTF-8 passages without
additional separators is `393103d34bb690a3989bf72d31ef29fd1469641fdaff9832cede93b8f79e9be5`.
The first call is measured separately. The next nine give a nearest-rank p95
equal to the largest warm observation. The first call need not start a cold process.

| Revision and workload                     | First (ms) | Warm p95 (ms) | Token counts during a SQLite transaction |
| ----------------------------------------- | ---------: | ------------: | ---------------------------------------: |
| Before, new regression on `bedaca48`      |      65.81 |         57.93 |                                   20,000 |
| After, focused 128-test run at `64fe861d` |     213.37 |        243.22 |                                        0 |

The first check failed on the count. The change moves all counting outside
the writer and preserves an existing build when the estimate needs approval.
It does not reduce synchronous CPU work. An earlier four-call probe on
`bedaca48` measured 62.72, 56.03, 57.83 and 57.43 ms. A first corrected run
alongside other suites measured 234.40 ms first and 143.09 ms warm p95.
The host load varied across these runs. The timings do not establish a speedup.
They measure whole quotes, including the test's rejection assertion, separately
from whether the connection is inside a transaction. They are neither statement
timings nor event-loop delay samples. M11 must profile synchronous quoting
alongside L27 B15 (write p95 at most 4 ms) and run B14 with streaming, report
reads and PDF ingestion (p99 at most 20 ms and maximum 50 ms).

### M4 candidate repeat, 2026-12-16

At `ce10d4ab` the opt-in tests ran serially in one Vitest worker on an Apple M4 Pro
(14 cores, 48 GiB, Darwin 27.2.0 arm64, Node 26.10.0). This is one local repeat
of the workloads above. It leaves the Linux write latency and worker memory
questions open. Reuse the verified offline cache described under Local inference
and the same report PDF. Set `CI=1` and run the following from the checkout.

```sh
KODA_CONTEXT_PERF=1 KODA_SKILLS_PERF=1 KODA_MEMORY_BENCH=provider \
  pnpm exec vitest run --project node --maxWorkers=1 --reporter=verbose --silent=false \
  src/core/context/compaction/performance.test.ts src/core/skills/performance.test.ts \
  src/core/api/compose/runner-search.test.ts src/core/memory/workload.test.ts \
  -t "measures the L07|measures L12|provider quote|L07 AC 25"
KODA_MEMORY_BENCH=local pnpm exec vitest run --project node --maxWorkers=1 \
  --reporter=verbose --silent=false src/core/memory/workload.test.ts -t "offline E5"
KODA_KNOWLEDGE_BENCH=accounted pnpm exec vitest run --project node --maxWorkers=1 \
  --reporter=verbose --silent=false src/core/knowledge/workload.test.ts
```

Warm p95 in milliseconds excludes the first sample.

| Operation                    | Warm samples | First (ms) | Warm p95 (ms) |
| ---------------------------- | -----------: | ---------: | ------------: |
| Assemble 1,000 messages      |           30 |       2.47 |          2.33 |
| Usage snapshot               |           30 |      0.135 |         0.033 |
| Index 600 skills             |          100 |       4.11 |          0.74 |
| Materialize 50 skills        |           20 |      48.38 |         29.42 |
| Recall against 2,500 vectors |           50 |      73.76 |          5.55 |
| Estimate 2,000 passages      |            9 |      86.05 |         61.28 |
| Search 100,000 chunks        |           32 |     137.66 |         41.76 |

The estimate counted zero passages under the SQLite write lock. E5 backfilled
687.22 texts/s. The whole process gained 906.12 MB of RSS up to the
end of backfill. This includes the test runner. The 20 MB report indexed in
7.792 s with 103 chunks and 103 vectors. The longest of 19 writes took
6.26 ms. The first import of the folder reached 4.37 ms across 10,009 writes.
The unchanged sync of 5,000 files took 192.83 ms. The first hybrid query included
reader startup and all 33 searches returned lexical and vector evidence.

## M3

Items of `docs/plan/m3-work-breakdown.md` §5.4, checked 2026-12-12 on the pinned packages.

### `m3-verify` item 3: prompt caching per family (package X)

- **Document:** L07 §5.9.
- **Evidence:** `@ai-sdk/anthropic` 4.0.119 reads `providerOptions.anthropic.cacheControl`
  (`{ type: 'ephemeral', ttl?: '5m' | '1h' }`) on a message and applies it to that message's last
  part, and it refuses more than `MAX_CACHE_BREAKPOINTS` (4) breakpoints (`dist/index.js`, the
  cache-control validator). `@ai-sdk/openai` 4.0.133 accepts `providerOptions.openai.promptCacheKey`
  (`dist/index.d.ts`, the Responses options schema). Google caches implicitly; Koda sends nothing.
  `src/core/context/assembly/cache.test.ts` (L07 AC 25, AC 3) checks the assembled request carries
  these fragments, at most four marks, and a 1h mark only where the model profile lists it.
- **Per family (package X2):** `@openrouter/ai-sdk-provider` 3.1.0 reads
  `providerOptions.openrouter.cacheControl` (falling back to `anthropic.cacheControl`) on system,
  user, assistant and tool messages and sends it as the part's `cache_control`
  (`dist/index.js`, `getCacheControl` in `convertToOpenRouterChatMessages`), so OpenRouter gets
  the four breakpoints in its own namespace. Mistral, xAI, DeepSeek, Ollama and custom adapters
  read no marker: an `explicit` profile there sends none and counts 0 (`cache.test.ts`, "X2").
- **Result:** verified (package); vendor acceptance of the 1h TTL open (smoke).

### `m3-verify` item 9: tokenizer ratios per family

- **Document:** L07 §5.3.
- **Evidence:** the initial ratios (OpenAI 1.00, Anthropic 1.10, Google 1.05, others 1.10) and the
  0.5–2.0 clamp are implemented in `src/core/context/tokens/calibration.ts`; the EMA moves them
  toward reported usage (`calibration.test.ts`, L07 AC 6). Real ratios need vendor usage reports.
- **Result:** open (smoke).

### `m3-verify` item 5: `@anthropic-ai/sandbox-runtime` (package P)

- **Document:** breakdown §2.6 and §5.4 item 5; L09 §5.10, §5.11.
- **Checked:** 2026-12-12, against the installed package (`node_modules/@anthropic-ai/
sandbox-runtime`, `dist/` and README) and by running it on Linux: Ubuntu 24.04.5 LTS, kernel
  6.18, bubblewrap 0.9.0 and socat 1.8.0.0 from apt, as root. macOS was not available.
- **Version and license:** 0.0.83, Apache-2.0. Dependencies: `zod@^3.25`,
  `@pondwader/socks5-server`, `commander`, `node-forge`. Only `src/core/sandbox/srt-adapter.ts`
  imports it, as a type-only namespace plus a dynamic `import()` on first use, so its `zod@3` and
  types never reach a port and a Core that never confines a command never loads it.
- **API:** `SandboxManager` is a process-wide singleton: `initialize(config)` once,
  `wrapWithSandbox(command, binShell?, customConfig?, abortSignal?)` is **async** and resolves to
  a shell line (Linux: `bwrap … --unshare-net …` with socat bridges inside the namespace to the
  host's proxy ports; macOS: `sandbox-exec -p <profile>`), `cleanupAfterCommand()` after each
  command, `reset()`. `customConfig.filesystem` (`denyRead`, `allowRead`, `allowWrite`,
  `denyWrite`) is per call; the network part is fixed at `initialize`. `checkDependencies()`
  checks binaries only and does not detect a user-namespace restriction.
- **Network-proxy hookup:** `network.httpProxyPort` / `socksProxyPort` make the library use an
  **external** proxy and never start its own; with an empty `allowedDomains` no host is allowed
  by the library itself. The sandboxed side sees `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY` set by
  `--setenv` without credentials, pointing at the bridges (`localhost:3128` HTTP, `:1080` SOCKS on
  Linux). Koda's per-process-group token therefore travels in an `export` prefix of the confined
  command line (`koda:<token>@…`, both letter cases, `socks5h` for `ALL_PROXY`). Observed: the
  host-side Koda proxy received `CONNECT example.com:443` with `Proxy-Authorization: Basic
a29kYTp0b2sxMjM=` (`koda:tok123`) from `curl` inside the sandbox, and a direct connection to a
  loopback listener of the host failed (`sandbox.posix.test.ts`, formerly `sandbox.linux.test.ts`).
- **Profile:** `denyRead` of the home directory denied `cat ~/.ssh/<file>` and `~/.aws`; a
  `denyWrite` entry works for a file that does not exist yet (`AGENTS.md` could not be created);
  writes into a denied tree land in a tmpfs and are lost. The library always adds mandatory write
  denials (`.git/hooks`, `.git/config`, shell rc files, found with ripgrep) and always makes
  `/tmp/claude` writable and sets `TMPDIR=/tmp/claude`. Koda re-exports `TMPDIR`/`TMP`/`TEMP` to
  the run's own temp dir; `/tmp/claude` stays writable and shared between commands (residual,
  L09 §5.10).
- **Ubuntu 24.04 AppArmor userns restriction:** not reproducible here (the kernel exposes no
  `apparmor_restrict_unprivileged_userns` and the tests run as root). The status probe runs
  `bwrap --unshare-user --unshare-net … /bin/true` itself, so a restricted host fails the probe
  and reports `userns_restricted` with the `guardrails.sandbox.ubuntu_userns` message on Ubuntu
  23.10 and later (`sandbox.test.ts`).
- **Composed path (P2, 2026-12-12, same Linux host):** T's `shell` tool through T's
  `LocalWorkspace`, `ProcessesArea.spawnerFor(scope)` (profile from the run's scope, one egress
  listener per command), bubblewrap + socat and the egress proxy deciding with G's real
  `egress_hosts` lists: `~/.ssh/id_ed25519` and `~/other-repo` unreadable; a host added through
  G's store reachable, a non-listed one refused (`403`, `blocked_hosts`, stored `egress.blocked`);
  the connection taints the session through G's taint store when the command ends, and the next
  command to a `write-capable` host is refused; shared `~/.npm` and `~/.m2/repository` read-only;
  `npm install` (npm 10.9, Node 22) succeeds against a loopback registry through the proxy, its
  cache in the per-worktree overlay; `AGENTS.md`, `.github/workflows/ci.yml` and
  `.git/hooks/pre-commit` unwritable, `AGENTS.md` writable once after an approved call
  (`src/core/api/compose/sandboxed-shell.test.ts`). Found and fixed on the way: a sandboxed
  request without a profile was refused (nothing built one), and a taint raised at the first
  connection refused `npm install`'s own second request.
- **macOS by construction:** the library's Seatbelt profile admits `(remote ip
"localhost:<port>")` for the external proxy port, which matches 127.0.0.1 and ::1
  (`dist/sandbox/macos-sandbox-utils.js`); Koda's listener binds 127.0.0.1 only, so the proxy
  variables on macOS now say `127.0.0.1`. The library realpaths existing profile entries
  (`normalizePathForSandbox`); the tests use realpathed temp dirs. `sandbox.posix.test.ts` and
  `sandboxed-shell.test.ts` run on macOS and skip where the probe is not `active`.
- **Ripgrep on Linux (found by CI at 9987529, fixed 2026-12-12):** `SandboxManager.wrapWithSandbox`
  expands deny patterns with ripgrep on Linux (`config.ripgrep`, default `{ command: 'rg' }`);
  `checkDependencies` reports `ripgrep (rg) not found` and the wrap fails when it is absent
  (`dist/sandbox/sandbox-manager.js`, `checkDependenciesCommon`; `dist/utils/ripgrep.js`
  spawns it). Koda's probe checked only bwrap and socat, so on GitHub's runner (no `rg` on PATH)
  the probe said `active` and all 10 sandboxed spawns of `sandbox.posix.test.ts` and
  `sandboxed-shell.test.ts` were refused with `sandbox_unavailable`. Reproduced here by running
  both suites with a PATH holding bwrap, socat, bash and the basics but no `rg`: exactly those
  10 tests failed (`/tmp/.../RG-repro.log`); after the fix the same run passes 10 of 10, not
  skipped. A user's machine has no `rg` either, so this was a product bug: before the fix a
  packaged Linux app would have refused every sandboxed command unless the user happened to
  have ripgrep installed. Fix: `core/api/compose/ripgrep.ts` resolves the bundled
  `@vscode/ripgrep` binary (mapped into `app.asar.unpacked`, which `asarUnpack` already
  covers), injected into the sandbox as a resolver; the adapter hands it to the library's
  `ripgrep` config and the probe runs the same command with `--version`, reporting `rg_missing`
  when it does not run. Regression: `src/core/api/compose/sandbox-without-rg.test.ts` (real
  library, `rg` absent from PATH; it reports `rg_missing` when the resolver is withheld).
  The log of a refused wrap now carries the library's error message (first 300 characters).
- **Seccomp helper's nested user namespace (found by CI at cc3c193, 2026-12-12):** GitHub's
  `ubuntu-latest` is now Ubuntu 26.04.1 (a VM, not a container; bubblewrap 0.11.1). With
  `kernel.apparmor_restrict_unprivileged_userns=0` the probe's bubblewrap started, so the status
  was `active`, but every confined command failed before it ran: `apply-seccomp: write
/proc/self/setgroups (nested userns is capability-restricted; caller must provide
CAP_SYS_ADMIN): Permission denied`. The library runs each command through its helper
  (`vendor/seccomp/<arch>/apply-seccomp`, `dist/sandbox/linux-sandbox-utils.js`
  `resolveApplySeccompPrefix`), which unshares a second user namespace inside bubblewrap's to
  install its `AF_UNIX` and namespace filters; that namespace had no capabilities. The likeliest
  cause is an AppArmor policy that admits bubblewrap and strips its children's capabilities
  (Ubuntu's `bwrap-userns-restrict` / `unpriv_bwrap`); not confirmed here (no such host: this
  container runs as root without AppArmor, where the helper works). A desktop with the same
  policy gets the same failure, so it is a product bug: the probe now also runs
  `bwrap … -- <helper> /bin/true` and reports `userns_restricted` (with the Ubuntu message)
  when it fails, logging its stderr (`sandbox.probed.detail`); execute then fails closed
  instead of every command failing. Not adopted: the library's helper-less mode
  (`allowAllUnixSockets: true`, bubblewrap `--disable-userns`), which would work there but no
  longer blocks Unix sockets, so a command could reach the session bus or `systemd --user` and
  start a process outside the sandbox (L09 §5.10 residual). Second finding in the same run: with
  the repository under the home directory (`/home/runner/work/...`), the home deny hid the helper
  inside the sandbox (`apply-seccomp: No such file or directory`); the adapter now adds the
  helper's directory to every profile's reads. CI unloads `bwrap-userns-restrict` when present,
  prints the AppArmor state, and its "Real sandbox suite ran or skipped" step states whether the
  real-sandbox suites ran (`KODA_SANDBOX_REPORT`, written by `sandbox.posix.test.ts`); a skipped
  case carries the probe's reason. Whether the next run on that runner is `active` is
  unverified until CI runs.
- **Result:** adopted for Linux (verified end to end, module and composed, skipped where the probe
  is not `active`). macOS Seatbelt runs the same suites on the `macos-ci` job (not run here: no
  macOS host); the AppArmor-restricted host stays manual (L09 AC 40). The frozen synchronous `Sandbox.wrap` cannot call the async library and
  returns `null` (fail closed); sandboxed commands go through `ProcessSpawner` with
  `sandboxed: true` and a `profile`, which confines them asynchronously.

### `m3-verify` item 7: process start time per OS; Windows Job Objects (package P)

- **Document:** breakdown §5.4 item 7; L06 §2.6, §6.1 step 1.
- **Linux:** field 22 of `/proc/<pid>/stat` (clock ticks since boot), parsed after the last `)`
  so a command name with spaces or parentheses does not shift fields (`proc-info.ts`,
  `spawner.test.ts`); verified, L06 AC 19 reaps only a pid whose start time matches
  (`registry.test.ts`). Group liveness: `kill(-pgid, 0)` plus a `/proc` scan that ignores zombies.
- **macOS:** `ps -o lstart= -p <pid>` with `LC_ALL=C` and `TZ=UTC0` (no `proc_pidinfo` without an
  addon), read field by field as UTC (`parseLstart`), so the Core's time zone and a DST change
  between boots cannot move it; parsing is unit-tested everywhere, the live check (start time of a
  child within 5 s of the spawn, stable, stored in the row) runs on `macos-ci`
  (`processes/platforms.test.ts`).
- **Windows:** no creation time and no Job Object from Node without a native addon. The spawner
  stores `proc_start_time` and `win_job` as `NULL`, kills trees with `taskkill /PID <pid> /T /F`,
  and the reaper does not signal a Windows pid it cannot match (it only closes the row). A Node
  leader with a Node grandchild is ended by `stop` and by `kill` on `windows-ci`
  (`processes/platforms.test.ts`).
- **Result:** Linux verified; macOS implemented, open; Windows Job Objects not available
  (residual: an orphan tree after a Core crash is not reaped on Windows).

### `m3-verify` item 4: provider-native web search (package U)

- **Document:** breakdown §5.4 item 4 and Q9; L08 §5.10 (`web_search` row), R109.
- **Checked:** 2026-12-12, against the installed provider packages (type declarations in
  `node_modules/@ai-sdk/*/dist/index.d.ts`).
- **Evidence:** provider-executed search tools exist in `@ai-sdk/anthropic` 4.0.119
  (`tools.webSearch_20250305`, `webSearch_20260209`, `webSearch_20260318`), `@ai-sdk/openai`
  4.0.133 (`tools.webSearch`, `webSearchPreview`), `@ai-sdk/google` 4.0.138 (`tools.googleSearch`),
  `@ai-sdk/xai` 5.0.61 (`tools.webSearch`), `@ai-sdk/mistral` 4.0.98 (`tools.webSearch`,
  `webSearchPremium`) and `@ai-sdk/deepseek` 3.0.97 (`tools.webSearch`).
  `@ai-sdk/openai-compatible` and Ollama expose no search tool. The catalogue has no per-request fee.
- **OpenRouter recheck on 2026-12-16.** In [version 3.1.0](../../package.json#L51),
  `dist/index.d.ts` lines 1000–1009 declare `tools.webSearch` and `dist/index.js` lines 5974–5977
  and 6309–6311 register the factory. An offline call to `provider.tools.webSearch({})`
  returned a tool of type `provider` with ID `openrouter.web_search` and made zero fetches.
  The [model profile](../../src/core/catalogue/merge.ts#L76) still defaults to `webSearch: false`.
- **Result:** brands with a tool are as listed; which models of a brand accept it stays a profile
  flag (`webSearch`, L04) and is open for the smoke run. `web_search` is exposed only where the
  profile has it (`web-tools.test.ts`); the fee is unknown (L00 §1.6) until a price source exists,
  so U records none and the ledger row of purpose `tool` (Q9) is not written at M3.

### Direct provider search

On 2026-12-16 the [Models API response](https://platform.claude.com/docs/en/api/models/retrieve)
included `capabilities.server_tools.web_search.supported`. The
[search tool protocol and pricing](https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool)
document the basic `web_search_20250305` request, the separate
`usage.server_tool_use.web_search_requests` count, and USD 10 per 1,000 searches in
addition to token costs. One search costs 10,000 microdollars. This resolves the
M3 price gap for direct supported profiles (R384). Other adapters need their own evidence.

The [composed runner cases](../../src/core/api/compose/runner-search.test.ts)
reproduce the request on loopback, test capability and authorization, and check
that a search plus fixture tokens totals 10,308 microdollars exactly once.
Encrypted continuation fields do not enter the next request. The fallback case
changes the target after an HTTP error. These are protocol and ledger checks.
Provider availability on a live account remains manual (M17).

### Not a numbered item: HTML to Markdown for `web_fetch` (breakdown §2.6)

- **Checked:** 2026-12-12, `turndown` 7.2.5 as pinned.
- **Evidence:** in Node it parses with its bundled DOM-less parser and makes no network request;
  `web-tools.test.ts` converts a page with a script, a style and a link offline under the egress
  guard.
- **Result:** turndown alone at M3 (L08 §5.10 note); defuddle and unpdf are not installed.

### Remaining `m3-verify` checks in [M3 §5.4](../plan/m3-work-breakdown.md#L1363-L1394)

Checked 2026-12-16 on macOS arm64 with Node 26.10.0, using the
[installed provider versions](../../package.json#L40-L58), local models and loopback servers.

- **[1. Streaming](../plan/m3-work-breakdown.md#L1368-L1372) — verified locally with `ai` 7.1.4.**
  [Tools without `execute`](../../src/core/provider-net/stream-step.test.ts#L106-L128) yield a
  `tool-call` and end the step with `tool-calls`. The [native runtime](../../src/core/runtimes/native/runtime.ts#L95-L145)
  maps `text-delta`, `reasoning-delta` and `tool-call` to `text.delta`, `reasoning.delta` and
  `tool.requested`. [The provider adapter](../../src/core/provider-net/stream-step.ts#L215-L265)
  takes usage and finish reason from `finish-step`. A normal finish emits `usage.reported` and
  `turn.completed`. [Aborting after a delta](../../src/core/provider-net/stream-step.test.ts#L130-L145)
  produces `rpc.cancelled` and one aborted row. The [composed Stop test](../../src/core/api/compose/runner-tools.test.ts#L1378-L1434)
  checks that missing usage is estimated from the partial output.

  In the [selected SDK adapters](../../src/core/provider-net/sdk.ts#L99-L132), the installed usage
  converters expose cache reads and reasoning counts when reported. Anthropic, OpenAI Responses,
  OpenRouter and OpenAI-compatible chat (Ollama and custom) also map cache writes. The xAI
  Responses, Google, Mistral and DeepSeek chat converters leave writes undefined.
  [Koda](../../src/core/provider-net/usage-map.ts#L27-L57) reads `inputTokenDetails.cacheReadTokens`,
  `cacheWriteTokens` and `outputTokenDetails.reasoningTokens`. Missing details default to zero.
  [Anthropic metadata](../../src/core/provider-net/one-shot.test.ts#L105-L134) splits writes by
  TTL, with unknown TTL counted as 5m. These are package mappings. Live field availability is open.

- **[2. Image URLs](../plan/m3-work-breakdown.md#L1373-L1374) — verified locally.**
  [Streaming](../../src/core/provider-net/stream-step.ts#L198-L213) and
  [one-shot calls](../../src/core/provider-net/one-shot.ts#L107-L119) share the
  [`experimental_download` hook](../../src/core/provider-net/sdk-errors.ts#L13-L32).
  In `ai` 7.1.4, `src/prompt/convert-to-language-model-prompt.ts` lines 435–506 pass every planned
  URL to the hook, including URLs supported by the model. The [image regression](../../src/core/provider-net/stream-step.test.ts#L323-L336)
  fails before model dispatch. With a rejecting hook and a counting stub for global `fetch`,
  six SDK probes observed zero fetches for supported and unsupported images, a multi-file prompt,
  a tool result, a generated file and a generated reasoning file. The separate `generateText`
  control reached the stub once per generated URL with the default downloader and zero times
  with the rejecting hook. The [composed title test](../../src/core/api/compose/routing-stream.test.ts#L119-L164)
  checks that a refused URL leaves the completed conversation with its fallback title and one
  estimated title usage row. [Inline bytes](../../src/core/provider-net/one-shot.test.ts#L267-L278)
  remain usable. All replies were synthetic.

- **[6. Opened paths](../plan/m3-work-breakdown.md#L1381-L1383) — macOS fallback verified.**
  [LocalWorkspace](../../src/core/workspace/local/verified.ts#L83-L151) uses `/proc/self/fd` on
  Linux. On this Mac, Node exposes no `F_GETPATH` on `fs`, its constants, promises or file handles.
  The fallback opens with `O_NOFOLLOW`, checks the real path in scope, compares handle and path
  `dev`/`ino` and rechecks the parent path before rename. [Parent swap, hard link and final symlink
  tests](../../src/core/guardrails/paths/paths.test.ts#L136-L175) passed. A path recheck cannot
  identify every move of the open handle. The [native handle checks in L09](../spec/logic/L09-guardrails.md#L1125-L1135)
  remain open for M11. The Windows branch checks the final link before opening and uses the same
  identity comparison. Windows and `GetFinalPathNameByHandleW` were unavailable here.

- **[8. Packaged ripgrep](../plan/m3-work-breakdown.md#L1387) — partial.**
  The [resolver tests](../../src/core/api/compose/sandbox-without-rg.test.ts#L85-L103) passed.
  A temporary archive made with `@electron/asar` 3.4.1 and the
  [unpack glob](../../package.json#L185-L188) placed the `@vscode/ripgrep-darwin-arm64` 1.18.0
  executable in `app.asar.unpacked`. Running it through the [path mapper](../../src/core/api/compose/ripgrep.ts#L19-L22)
  returned `ripgrep 15.0.0`. M11 still needs a packaged Electron launch and macOS signature
  verification. No signed release artifact was available.

- **[10. Keychain anchor](../plan/m3-work-breakdown.md#L1390-L1392) — fallback verified.**
  [Main](../../src/main/core-supervisor.ts#L58-L62) supplies no Keychain adapter at M3.
  The [bridge](../../src/main/bridge/vault-anchor.test.ts#L20-L50) reports unsupported and the
  [Core](../../src/core/secrets/row-mac/anchor.ts#L210-L234) selects `kernel_meta` on every
  shipping platform. A failed Keychain read on a supported bridge stays unreadable. An anchor in
  the database cannot independently detect rollback of the whole database
  ([L03 T15](../spec/logic/L03-secrets-security.md#L1406)). The [addon](../spec/logic/L29-packaging-release.md#L187)
  and [same-machine restore](../spec/logic/L03-secrets-security.md#L1309-L1312) remain M11 work.
  The Keychain cases used a fake host.

- **[11. Live stream](../plan/m3-work-breakdown.md#L1393-L1394) — not verifiable here.**
  No vendor account was used. The [opt-in smoke suite](../../test/smoke/providers.smoke.ts#L45-L97)
  checks a one-shot ledger entry and a separate `generateText` tool round trip. A
  [loopback HTTP test](../../src/core/provider-net/funnel.test.ts#L241-L261) observed `AbortError`
  on the pending body read. The outstanding [live check](../spec/logic/L28-testing-quality.md#L389-L407)
  requires one brand, streaming with a tool call, recorded usage and confirmation that Stop
  cancels an in-flight HTTP stream.

### L06 AC 32 CPU diagnostic

Six runs on `42aa80b6` on 2026-12-16. The Mac ran macOS 27.2.1 on ARM64 with
14 logical CPUs, 48 GiB and Node 26.10.0. The separate Debian 12.15 ARM64 guest ran
Node 24.24.0 with three virtual CPUs. Each run used a headless test build over
the real WebSocket transport with an
isolated workspace and four agents. A separate direct conversation and an event
subscriber were opened for each. The scripted provider streamed 500 fixed-width
chunks per conversation at 50 chunks per second. All four runs had to be executing
at both ends of the steady interval and then finish with the expected text.

The [process counters](../../src/core/api/system-facade.ts#L106-L116) provide cumulative
CPU as a percentage of process uptime. At each sample, multiply uptime in milliseconds
by the percentage divided by 100 to recover cumulative CPU milliseconds. Divide the
change in CPU time by the change in uptime, then multiply by 100. One fully occupied
logical CPU is 100%. The full interval starts before the four sends and ends when
the active count returns to zero. The steady interval starts once all four are active.

| Trial   | Full wall ms | Full CPU ms | Full CPU % | Steady wall ms | Steady CPU ms | Steady CPU % | Delta events |
| ------- | -----------: | ----------: | ---------: | -------------: | ------------: | -----------: | -----------: |
| macOS 1 |        10473 |    1383.802 |     13.213 |           8002 |       987.279 |       12.338 |         1997 |
| macOS 2 |        10494 |    1433.962 |     13.665 |           8004 |      1032.599 |       12.901 |         1998 |
| macOS 3 |        10486 |    1381.145 |     13.171 |           8003 |      1024.153 |       12.797 |         1999 |
| Linux 1 |        10838 |    1584.368 |     14.619 |           8003 |       1062.57 |       13.277 |         1995 |
| Linux 2 |        10756 |    1565.165 |     14.552 |           8007 |      1060.714 |       13.247 |         1997 |
| Linux 3 |        10658 |    1678.783 |     15.751 |           8002 |      1178.048 |       14.722 |         1997 |

On macOS the medians were 13.213% over the full interval and 12.797% in
the steady interval. On Linux the respective medians were 14.619% and 13.277%.
The third Linux trial used 15.751% over the full interval, above the 15% target.
Different numbers of delta events reflect batching. All 12,000 scripted chunks
were accounted for in the text. This diagnostic does not establish the result on
the release reference machines. The latency check on the injected clock remains separate.

The earlier closing notes did not contain measured B14 results. That workload requires
three 100-token/s streams with tool calls, a report and ingestion of a 20 MB PDF together.
The report and ingest workloads were absent at M3. M11 owns the full measurement and
the reference-machine CPU check.

## M2

Items of `docs/plan/m2-work-breakdown.md` §5.4, checked 2026-12-11 on the pins of item 2.

### `m2-verify` item 1: models.dev `api.json` shape

- **Document:** L04 §5.3, line 466 ("models.dev shape").
- **Checked:** 2026-12-11, `GET https://models.dev/api.json` (the download `pnpm catalogue:update`
  makes; the committed `resources/catalogue.json.gz` is its output for the mapped providers).
- **Evidence:** the body is a map of provider id → `{ id, name, models }`; `models` maps model id →
  `{ id, name, description?, family?, type?, reasoning, reasoning_options?, tool_call,
structured_output?, knowledge?, release_date, modalities: { input, output }, open_weights,
limit: { context, output, input? }, status?, cost? }`. `cost` holds `input`, `output`,
  `cache_read`, `cache_write`, `input_audio`, `output_audio`, `reasoning`, `tiers` (each with
  `tier: { type: 'context', size }`) and `context_over_200k`, in USD per 1M tokens.
  `reasoning_options` entries are `{ type: 'toggle' }`, `{ type: 'effort', values }` or
  `{ type: 'budget_tokens', min, max }`. `status` is `deprecated`, `beta` or `alpha`. `type`
  includes `chat`, `embedding`, `image`, `video`, `realtime`, `reranking`, `transcription`,
  `speech`. There is no `ollama` provider (only `ollama-cloud`), so Ollama models use local-server
  data only, as §5.3's brand map allows.
- **Result:** confirmed, with the additions above. Package A's schema
  (`src/core/catalogue/models-dev.ts`) follows it; `snapshot.test.ts` parses the committed file.

### `m2-verify` items 2–8 (package D, provider-net)

| #   | Marker                                                                  | Document, line                           | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Result                                                                    |
| --- | ----------------------------------------------------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| 2   | each `@ai-sdk/*` factory accepts and calls a custom `fetch`             | breakdown §5.4 item 2                    | `src/core/provider-net/sdk.ts` passes the funnel's `fetch` to all nine factories; `one-shot.test.ts` ("keeps the key in the auth header only") and `sdk.test.ts` (AC 9 rows) see every call of Anthropic, OpenAI, Google, xAI, Mistral, DeepSeek, OpenRouter, Ollama and custom arrive at the fake server with the key the funnel injected, which no factory holds (`PLACEHOLDER_KEY`). The egress guard would fail any call that bypassed it.                                                                          | Verified (package)                                                        |
| 3   | `providerOptions` keys per family                                       | L04 §5.6 (table and the paragraph below) | `sdk.test.ts` "L04 AC 9 (payload half)": the request body of each family carries the exact native parameter: `output_config.effort` + `thinking` (Anthropic effort), `thinking.budget_tokens`, `reasoning.effort` (OpenAI and xAI, Responses API), `generationConfig.thinkingConfig.thinkingLevel` / `thinkingBudget`, `thinking.type` (DeepSeek), `reasoning.effort` (OpenRouter), `think` (Ollama passthrough), `reasoning_effort` (custom via `openaiCompatible.reasoningEffort`). L04 §5.6 now lists the fragments. | Verified (package); vendor acceptance open (smoke)                        |
| 4   | list endpoints, auth headers and shapes per brand; OpenRouter key probe | L04 §5.5 line 510                        | `listing.test.ts`: Anthropic `GET /v1/models` with `x-api-key` + `anthropic-version: 2023-06-01`, paged by `after_id`; Google `GET /v1beta/models` with `x-goog-api-key` (never `?key=`); OpenAI, xAI, Mistral `GET {base}/models` (`/v1/models`), DeepSeek `GET /models`, with `Authorization: Bearer`; OpenRouter probe `GET /api/v1/key` with the key, public list without. Shapes are the Zod schemas of `listing-schemas.ts`.                                                                                      | Shapes as documented by the vendors; live check open (smoke)              |
| 5   | error bodies for `auth_failed` / `billing` / rate limits; header names  | L04 §5.10 line 751, §6                   | `error-map.ts` markers (`insufficient_quota`, `credit balance is too low`, `insufficient credits`, `insufficient_balance`, `context_length_exceeded`, `prompt is too long`, …) and `retry-hints.ts` (`retry-after-ms`, `retry-after`, `anthropic-ratelimit-*-reset`, `x-ratelimit-reset-requests/tokens`); `error-map.test.ts`, `retry.test.ts`. The SDK packages surface status, headers and body unchanged (`APICallError`), so the mapping applies to SDK calls too (`sdk-errors.ts`).                               | Implemented from vendor docs; live check open (smoke)                     |
| 6   | OpenRouter `usage.cost`; `/api/v1/key` fields                           | L04 line 760; L21 §5.3 step 4a           | `@openrouter/ai-sdk-provider` 3.1.0 parses `usage.cost` into `providerMetadata.openrouter.usage.cost` (dist `index.js` OpenRouterProviderMetadataSchema); provider-net requests usage accounting (`usage: { include: true }`) and stores it as `providerCostMicro` (`one-shot.test.ts`, L21 AC 5). `/api/v1/key` read as `data.limit` (nullable), `data.usage`, `data.limit_reset` (nullable) (`local.test.ts`).                                                                                                        | `usage.cost` verified (package); `/key` fields live check open (smoke)    |
| 7   | Ollama and LM Studio endpoints; Ollama OpenAI-compatible `think`        | L04 §5.7 line 568                        | `local.test.ts`, `listing.test.ts`: `/api/version`, `/api/tags`, `POST /api/show` (`capabilities`, `model_info.<arch>.context_length`), `POST /api/pull` NDJSON (`status`, `total`, `completed`, `error`), LM Studio `/api/v0/models` (`type`, `state`, `max_context_length`). `@ai-sdk/openai-compatible` passes unknown `providerOptions.ollama` keys into the body (dist `getArgs`), so `think` reaches Ollama's `/v1/chat/completions`; whether Ollama honours it there cannot be checked offline.                  | Adapter decided provisionally (L04 §5.7); `think` live check open (smoke) |
| 8   | cache writes by TTL                                                     | L21 §5.2 line 262                        | `@ai-sdk/anthropic` 4.0.119 puts the raw `usage` (with `cache_creation.ephemeral_5m_input_tokens` / `ephemeral_1h_input_tokens`) in `providerMetadata.anthropic.usage`; `usage-map.ts` splits `cacheWriteTokens` by it, unknown TTL → 5m (`one-shot.test.ts` "splits Anthropic cache writes by TTL").                                                                                                                                                                                                                   | Verified (package)                                                        |

### `m2-verify` item 3, detail of the unit half (package A): `providerOptions` keys per family under AI SDK 7

- **Document:** L04 §5.6, line 541.
- **Checked:** 2026-12-11, against the type declarations and option schemas of the pinned packages
  (`node_modules/<package>/dist/index.d.ts` and the provider-options schema in each package's
  source map): `@ai-sdk/anthropic` 4.0.119, `@ai-sdk/openai` 4.0.133, `@ai-sdk/google` 4.0.138,
  `@ai-sdk/xai` 5.0.61, `@ai-sdk/deepseek` 3.0.97, `@ai-sdk/mistral` 4.0.98,
  `@ai-sdk/openai-compatible` 3.0.104, `@openrouter/ai-sdk-provider` 3.1.0.
- **Evidence:** Anthropic `{ anthropic: { effort: 'low'|'medium'|'high'|'xhigh'|'max', thinking:
{ type: 'adaptive' | 'enabled', budgetTokens } | { type: 'disabled' } } }`; OpenAI
  `{ openai: { reasoningEffort } }` (`none`…`max`); Google `{ google: { thinkingConfig: {
thinkingLevel } } }` (Gemini 3) or `thinkingBudget` (2.5); xAI `{ xai: { reasoningEffort } }`;
  DeepSeek `{ deepseek: { thinking: { type }, reasoningEffort } }` (`low`, `high`, `max`); Mistral
  `{ mistral: { reasoningEffort } }`; OpenRouter `{ openrouter: { reasoning: { effort } |
{ enabled } } }`; OpenAI-compatible `{ openaiCompatible: { reasoningEffort } }`, and unknown keys
  under the provider's own name pass into the body (how Ollama's `think` would travel; whether the
  endpoint honours it is item 7, package D).
- **Result:** confirmed for the unit half: `src/core/catalogue/families.ts` builds these payloads
  and `effort.test.ts` (L04 AC 9) asserts each family and level. The integration half (the fake
  provider sees the same body) is row 3 of the table above.

### Not a numbered item: bundled plan list (`resources/plans.json`, L04 §2.8)

- **Checked:** 2026-12-11, claude.com/pricing: Claude Pro $20/month, Claude Max $100/month, Claude
  Ultra $200/month (monthly billing, US list price).
- **Result:** those three are in the file with `effectiveFrom` 2026-12-11. ChatGPT, Copilot and
  SuperGrok list prices could not be checked from this environment, so they are left out (L04 §2.8
  as edited: no guessed price).

## M12: levels of effort (2027-01-02)

Read without an account. The programs were started in an empty home and without a network, so no
list of a signed-in plan was seen: `docs/testing/manual-checklist.md` has that part.

| Source                                                                                                               | What it says                                                                                                                                                                                                                                                                                                                          |
| -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Effort in the Claude API](https://platform.claude.com/docs/en/build-with-claude/effort.md)                          | `low`, `medium`, `high`, `xhigh`, `max`. Version 4.7 and later take all five; `max` also exists on 4.6. Opus 4.5 takes the first three and no adaptive thinking. `thinking: disabled` is refused by Fable 5 and later and by Opus and Sonnet 5.5 and later.                                                                           |
| [Model list of the Claude API](https://platform.claude.com/docs/en/api/models/list.md)                               | `capabilities.effort` with `supported` and one entry per level (`xhigh` may be null), `max_input_tokens`, `max_tokens` (0 = not stated).                                                                                                                                                                                              |
| [Claude Code 2.1.358](https://www.npmjs.com/package/@anthropic-ai/claude-code)                                       | `--effort <level>` with the same five. `initialize` on the stream protocol answers with `models[]`: `default`, `sonnet`, `fable`, `opus`, `haiku`, each with `supportsEffort` and all five `supportedEffortLevels`. 19 KB, no message sent. [A level that a model lacks is lowered](https://code.claude.com/docs/en/model-config.md). |
| [Codex 0.180.0](https://raw.githubusercontent.com/openai/codex/rust-v0.180.0/codex-rs/protocol/src/openai_models.rs) | `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, `ultra`, `persistent`, or a custom name. `model/list` of the app server gives the levels and the default of each model as in the table of L04 §5.6; only GPT-6.3 Astra has `persistent`.                                                                                  |
| [Reasoning in the OpenAI API](https://developers.openai.com/api/docs/guides/reasoning.md)                            | `none` to `max`, by model. No `ultra`.                                                                                                                                                                                                                                                                                                |
| [models.dev](https://models.dev/api.json)                                                                            | The levels of every model in the table of L04 §5.6 for the API. The bundled file was refreshed with it.                                                                                                                                                                                                                               |
| `@ai-sdk/openai` and `@ai-sdk/anthropic` as installed                                                                | `reasoningEffort` takes `none` to `max` and refuses anything else; `effort` takes the five levels. A model name that the package does not know is passed through with both, so no value has to be forced past a package.                                                                                                              |
