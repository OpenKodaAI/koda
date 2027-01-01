# M5 — MCP and integrations

The [eight exit checks](m5-reports/exit.md) passed on [`87103ff7`](https://github.com/ryan-mf-eloy/koda/actions/runs/50098037619). The [handoff](handoff.md) and [M4 §5.3](m4-work-breakdown.md#53-later-producers-and-retests)
supply the starting obligations. [L15](../spec/logic/L15-mcp.md) and
[L16](../spec/logic/L16-integrations-accounts.md) own the detailed rules and test cases.
[Decisions R553–R569](../spec/logic/RECONCILIATION.md#m5-planning) settle the planning questions.
The [master plan](logic-phase.pt-BR.md) records closure only after §5.2.

## 1. Baseline and risk

Start from the M4 documentation boundary `3a4da74e`. Recount after the freeze and at exit.

| Measure        | M4 handoff                                                                                                                                             | M5 work                                                                                                                     |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| Contract 0.5.0 | 306 paths in each test build, three test-only. Of 303 production paths 265 returned validated data on both legs and 38 had at least one typed refusal. | Freeze 0.6.0 additively. Keep separate counts for registered, implemented, successfully exercised, refused and unavailable. |
| L30            | 23/32 including 14 UI or device rows. 49 legacy hook calls plus a comment.                                                                             | Migrate row 17 to reach 24/32. Remove all eight legacy integration reads including the two outside hooks.                   |
| Coverage       | 610/1,360 named, two manual, 748 assigned.                                                                                                             | Account for all 96 in §3.1. Report partial variants and remaining debt separately.                                          |
| Verification   | 99 reference lines across all remaining milestones.                                                                                                    | Resolve or explain 71 in §3.2. References are not 71 distinct vendor claims.                                                |

**High risk.** Installing executable code, issuing credentials, persisting authority and
running untrusted tools span processes, database, vault and UI. Keep transport in L15,
account identity and permissions in L16, effective decisions in L09 and execution in L08.
Build on the L03 guarded client and Secure Forms, L01 process tracking, L02 storage,
existing tool registry, frame resolver and L30 cache. A second policy engine or a second
secret store would make revocation unverifiable. Record new dependencies, data models and
module boundaries in ADRs with alternatives and consequences before integration.

## 2. Coordinator freeze before wave 1

### 2.1 Contract inventory

Use L15/L16 §3 for the input, output, principal, limits and errors of each procedure.
Register each path, metadata and capability together. Wire typed unavailable handlers until
their services exist. Validate both sides, including stream errors and cancellation. The
authenticated principal and client id come from the channel. Commands use the existing
idempotency and change sequence envelope. No sensitive request or result enters replay,
telemetry or an error detail. Keep stable prefixes from L00 and render message references
in English and Brazilian Portuguese.

| Module       | Queries                                                                                                  | Commands                                                                                                                                                                                                                                                                                                     | Streams                    |
| ------------ | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------- |
| MCP          | listServers, getServer, listTools, listResources, listPrompts, searchRegistry, scanImports, listRuntimes | createServer, updateServer, removeServer, consent, previewTools, setEnabled, start, stop, restart, testDraft, reviewTools, setToolEnabled, startAuth, confirmAuthIssuer, provideAuthClient, cancelAuth, readResource, getPrompt, applyImport, respondElicitation, appToolCall, installRuntime, removeRuntime | logs, authFlow, runtimeJob |
| Integrations | list, get, listActivity, connectMethods                                                                  | startConnect, cancelConnect, nameAccount, setDefaultAccount, setAccountAgents, setAgentAccess, setScopeEnabled, disconnectAccount, disconnectAll, setAllowOnHosts, setApiCredential, authorizeHost, revokeHostGrant, confirmHostGrantRevoked, checkAccount                                                   | connectFlow                |

- Add the server, masked config, launch and tool views, staged import ids, runtime and
  account views, catalogue schema, risk and action references, activity, auth states,
  `mcp-app` block, events, errors and three fixed redirects. Reuse `mcpBytes`,
  `runtimeBytes`, `labs.mcpApps`, `mcp.runtime.preferManaged`, frame resolution, topics
  and existing integration error codes. Distinguish the catalogue key from an account id.
- Bind draft secrets to individual Secure Forms, draft tests to confirmation hashes,
  reviews to the displayed tool set and BYO continuations to the nested auth flow.
  An account duplicate is a successful reconnect notice. Host copies require a challenge.
  Public views expose no grant ref, full secret URL, pending form or token.
- Resolve `accessFor` against current state. Enabling a server, tool or scope, adding
  an agent, widening access, disabling ask-first or enabling reply-in-place requires
  local authority. Exercise narrowing from a device and widening concealed within a
  mixed change. Remote default changes and disconnects require desktop approval.
  Enforce chat scope on App calls. Recheck after waits and before committing.

### 2.2 Data, lifecycle and ports

Append timestamped STRICT migrations after `20261222000900`. Leave earlier checksums
intact. Exercise empty and populated upgrades, replay, rollback, bad flags, JSON checks,
foreign keys, duplicate owners, missing owners, collisions, restart and import sanitation.

- Store servers, scoped unique names including null workspace, pins and lock blobs,
  App origins, tools and previous approved definitions, registry cache, OAuth clients
  and grants, and elicitation metadata without answers. Keep logs in redacted rings.
  Revoke before deleting owners and delete a shared registration only at last use.
- Store accounts, links, signed grants, scope policy, activity and host grant obligations.
  Use one default per integration and one identity per integration and normalised site.
  Insert an account without its grant, attach the exclusively owned grant and link
  back in the same transaction. Validate the reciprocal link. Keep nullable account
  references for outstanding revocations and preserve identifiers in history and Git
  profiles. Enforce host identity through the port until L24b supplies its table.
- Prepare MAC tickets before the writer. Sign and publish feed changes with the rows,
  never await network, vault or child work under a write lock. Test locked narrowing,
  replay, agent deletion, restore and import resets. Boot starts no MCP server.
  Count packages and runtimes, exclude runtime installs from backups, remove the MCP
  root at wipe and exercise failure reporting. Do not erase unrelated installations.
- Compose through public module ports. Use L16 §3.5 for agent writes, skill availability,
  accounts, knowledge, forge credentials, bridge updates and revocation. L15 owns
  the sole OAuth engine, runtime and internal read path. The coordinator owns shared
  manifests, router, dependency pins, migrations, composition, coverage baselines and
  the team brief. Require isolated clean branches and integrate one change at a time.

## 3. Waves and acceptance

### 3.1 Missing identifier ledger

Each row assigns the complete criterion, including all subcases in the source. A test title
such as `L15 AC 5` identifies behaviour. Record the exact case and remaining variant in an
evidence index. Neither a path declaration nor a test of an injected port proves desktop use.

| Owner      | Spec | AC numbers                                              | Count | Required proof                                                                 |
| ---------- | ---- | ------------------------------------------------------- | ----: | ------------------------------------------------------------------------------ |
| OAuth      | L03  | 45                                                      |     1 | Guarded discovery and confirmed origin scope                                   |
| Sessions   | L06  | 54, 59                                                  |     2 | Unique external conversations and sender isolation                             |
| Tools      | L08  | 18, 43                                                  |     2 | Authoritative risk classes and timeout effects                                 |
| Policy     | L09  | 7, 25, 56, 57, 61, 62, 76, 77                           |     8 | Account grants, external isolation, taint, skills and runtime acknowledgements |
| Launch     | L15  | 1, 2, 3, 4, 6, 19, 20, 24, 25, 26, 31, 34, 35, 41       |    14 | Imports, pinning, runtime and sandbox                                          |
| OAuth      | L15  | 7, 8, 9, 10, 11, 12, 13, 27, 28, 36, 38, 42             |    12 | HTTP, redirects, metadata, refresh and revocation                              |
| Tools      | L15  | 5, 14, 15, 22, 23, 29, 30, 39, 40, 43                   |    10 | Consent, exposure, internal calls and shared execution                         |
| Frames     | L15  | 16, 17, 18                                              |     3 | Elicitation, Electron and device frames                                        |
| Transport  | L15  | 21, 32, 33, 37                                          |     4 | Principal checks, secret isolation and host boundaries                         |
| Catalogue  | L16  | 1, 2, 14, 17, 20                                        |     5 | Entries, evidence, failure handling and metadata                               |
| Accounts   | L16  | 3, 4, 5, 10, 11, 12, 13, 18, 19, 21, 23, 24, 36, 37, 38 |    15 | Flows, identity, defaults, activity, health and removal                        |
| Policy     | L16  | 6, 7, 8, 9, 15, 16, 22, 26, 29, 33, 34                  |    11 | Routing, scope, row integrity, separate API identity and send policy           |
| Connectors | L16  | 27, 28, 32, 35, 40                                      |     5 | Native, database, bridge and event consumers                                   |
| Hosts      | L16  | 25, 30, 31, 39                                          |     4 | Home routing, transfer, grant lifecycle and confirmation                       |

The 13 inherited criteria plus 43 in L15 and 40 in L16 total 96. §5.3 assigns
the outstanding real producers even when a portable case is already named.

### 3.2 Wave 0 — evidence and feasibility

The catalogue owner maintains [the verification log](../testing/verify-log.md) and dated
`docs/research/integrations/<id>.md` files. Count source lines at the M4 boundary with
`git grep -in m5-verify 3a4da74e -- 'docs/spec/logic/L*.md'`. Map repeated references to
one evidence record per claim. Keep date, primary source, redacted observation, method,
region, limits, unresolved fields, reason and responsible milestone. Track these even
when a connector ships later. Never turn an SDK type, a unit fixture or a login page
into evidence of a live exchange.

| L-doc | Lines | Investigation                                                                                                                                                                                                                   |
| ----- | ----: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L13   |     6 | Notion and Confluence browse/search and fetch names, native Drive, Dropbox and Graph enumeration, changes, export and file fields.                                                                                              |
| L16   |    50 | All catalogue methods, versions, issuer and resource metadata, device and public registration requirements, native fields, token lifetimes, refresh rotation, revoke family and sibling effects, event access and host support. |
| L17   |     3 | Linear client comment ids, Jira comment properties and the read operations required by task sync.                                                                                                                               |
| L18   |    11 | Per-source signature bytes, headers and vectors, replay, retention, hooks per receiver, cursor and dedup fields, retries, rate limits, delivery, API token compatibility and attachment limits.                                 |
| L28   |     1 | Manual M25 authenticated connector checks on real accounts.                                                                                                                                                                     |

Run focused spikes before freezing dependent paths.

1. **MCP client and Apps.** Verify actual package exports, supported protocol negotiation,
   transport cancellation, JSON-RPC and Apps versions, process ownership and injection of
   the guarded HTTP client. Demonstrate stdio and Streamable HTTP against local fixtures.
   Pin supported versions and record any deviation from L15 with the reason and an ADR.
2. **Launch.** Exercise real package-manager argument handling and a local registry,
   hashed installs, locked replay, Windows shims, sandbox capability reports, managed
   runtime download, signature and checksum rejection. Distinguish an archive fixture
   from a verified distribution pin. Keep downloads opt-in.
3. **Catalogue.** For each of the 40 L16 §5.2 rows and every mock id, verify the path
   in R64 order. Capture public protected-resource and authorization metadata or the
   public probe, issuer binding, scope requirements, revocation, identity and fallback.
   Distinguish advertised methods, successful public probes, authenticated smoke and
   unavailable checks. No secret, real client id or invented project domain in fixtures.
4. **Scheduling and live evidence.** L16 AC 14 requires a weekly and pre-release network
   check, issue on failure and release selection tested on drift. Exercise local fixtures,
   probe logic and generated reports first. Record actual job evidence separately. No
   automatic live traffic in ordinary suites. Missing deployment permission or credentials
   remains external. Never claim that a scheduled run or issue publication occurred from
   a dry run.

The six required paths are GitHub and GitLab native accounts, Linear, Notion and Sentry
MCP OAuth and the Hugging Face token path. A failed check remains visible. Choose the
next verified method, otherwise display the unverified notice and require a deliberate
attempt with valid inputs. Do not silently move a credential to another method or host.
If a required path lacks public evidence, leave the gate open. Owner registrations, the
metadata domain, Pages controls, vendor acceptance and authenticated smoke are separate
external items. Preserve guided BYO, public PKCE, device, DCR and token routes where
supported. Use a generated loopback fixture to test CIMD without activating it.

### 3.3 Wave 1 — launch, OAuth and catalogue

**Launch** owns review, import and supervised runtime. Exercise byte-identical source
files, invalid per-file parses, missing secret placeholders, cached registry age, exact
npm, wheel, image and binary pins, unchanged argv, script drift and a minimal environment.
Test pre-consent silence, a bounded one-shot draft, consent invalidation and preview expiry.
Use the real child registry, shutdown, kill, crash/backoff, shared roots, idle stop and
redacted log rotation. Cover system and managed Node and uv, removal, checksum failures,
major consent and same-major replacement. Test the Windows batch and macOS confinement
branches on those operating systems. An unavailable sandbox has a visible reason.

**OAuth** owns the AS fixture and L03 client extension. Exercise the guard on discovery,
token, refresh, registration, revoke and deletion. Check resolution and destination at
every request. Assert zero outbound requests on refused or unconfirmed origins. Cover
the configured loopback exception, per-server private-origin confirmation, cross-domain
issuer consent, redirects and blocked schemes in both Core and main. Bind the exact
resource, issuer, path boundary, PKCE, state and audience. Exercise all three fixed
ports, ephemeral DCR, registration reuse and cleanup, lost callbacks, denied grants and
ten-minute expiry. Ten concurrent failures refresh once. Restart during refresh, rotate,
remove an account concurrently and prove no credential returns after removal.

**Catalogue** validates R64 method order, delivery, regions, permission patterns, policy,
events, evidence, guides, identity and summaries. Keep all local and remote MCP entries
including Figma, Docker, MongoDB and Redis. Cover GitHub and GitLab public and self-hosted
accounts, CLI reuse without persistence, account-bound HTTPS and DCR/BYO client isolation.
The three paths must agree on the auth and tool preview boundary before integration.

### 3.4 Wave 2 — tools, accounts and policy

**Tools** connects the manager to L07/L08. Exercise namespacing, collisions, definition
hashes, previous diffs, removed/rejected flaps, scope changes, manual raises, batching,
sticky user disables and automatic acceptance only for permitted changes. Index approved
tools once. Test the token threshold, LRU and cap through the existing deferred search.
Search and load start no process. Re-evaluate the selected tool at dispatch, including
after an approval or reconnect. Reject a changed definition. Recompute classes from
trusted declarations and catalogue rules even after cache edits. Guard internal reads
with L15 §5.9, including rate, approval and read-only checks. Exercise resources, prompts,
blob results, roots, timeouts, 403 step-up, kill and no-run elicitation cancellation.

**Accounts** owns connect, default promotion, reconnect, disconnect and health. Test one
flow per integration, three total, ten accounts, identity mismatch, duplicate adoption
without revocation, polling backoff, idle probes, offline recovery, SSO and token-expiry
warnings. Separate locked-vault holds from expired-account sign-in. Preserve agent links
on reconnect. Exercise pending and terminal activity, 500-row and 90-day retention,
actor attribution and event persistence. Stop clients before revocation. Wipe must call
each owner once, report failures and leave deletion to storage. Test cancellation during
an in-flight probe, refresh or tool call.

**Policy** integrates L10 grants and L09. Intersect selected account, effective signed
grant, enabled scope and approved definition. Sanitize account labels and strip the
routing selector. Test the collision case, forged account choice, off/default consistency,
unmapped scopes, locked and tampered rows, separate API identity, reconsent and revocation
between search and call. Explicitly test ask-first over an allow rule, reply-in-place
only for the delivering account and thread, attachment provenance, eleventh reply,
external reads every time and preview suppression on a tainted send. Check approval
denial, expiry, cancellation, duplicate answer and a crash before the side effect.

### 3.5 Wave 3 — production composition and bridge boundaries

Run tests under `src/core/api/compose/` with the production router, database, vault,
runner, tool registry, change feed and fake vendors at the network or child boundary.
Do not replace the module whose wiring the test claims to exercise.

| Owner and entry                          | Required composed observation                                                                                                                                                                                                                                                                                                                           |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Launch and tools through L28 S8          | On Linux, macOS and Windows import a real stdio fixture disabled, consent, preview, enable, call, change description, lose visibility and require review before reuse. Inspect logs, process reaping and an actual model request.                                                                                                                       |
| OAuth and accounts through real HTTP     | The fixture AS and MCP server see only the expected credentials. Start, refresh, reconnect, disconnect and restart through the client. Check auth and connect streams, drawer state and the persisted event.                                                                                                                                            |
| Knowledge through `compose/knowledge.ts` | Replace the empty account source and blanket forge rejection. Browse and select a real account, sync with granted reads, change selection, enumerate cursorless including empty removals (R548), reject truncated replacement, revoke during fetch, reconnect and reread. Preserve prior valid data on failure.                                         |
| Skills, agents and context               | Replace no-op grant ports on create, edit, duplicate, transfer and deletion. Recompute required skills and tool usage on the next step. Exercise provider-native search first and the connected search fallback (R249) with citations, taint and charging.                                                                                              |
| Sessions and policy                      | Route paired senders to isolated conversations, reject a mismatched key, ignore cross-agent mentions. Inspect the actual request for owner text, global skills, memory, knowledge, output roots and protected writes. Apply taint on delivery and separately require the external runtime acknowledgement.                                              |
| Frames through `compose/content.ts`      | Fetch actual `ui://` content from the fixture server through a producing tool. Exercise desktop navigation and media denial, unique origins, bootstrap, CSP intersection, link confirmation, trusted one-use gesture within five seconds, stale and foreign frames, revocation and tainted approvals. The M4 test-only resolver cannot prove this path. |
| Elicitation and recovery                 | Decline sensitive forms, accept ordinary fields, require explicit browser action for allowed URLs. Verify `waiting_input`, timeout, cancellation, no stored secret answers and safe recovery after restart.                                                                                                                                             |
| Storage and host boundaries              | Verify import reset, last-account removal, owned secret deletion, locked revocation, failure reporting, no credential in a bundle and an outstanding manual revoke after disconnect. Keep real host transport evidence separate.                                                                                                                        |

For bridge and connector fixtures use L28 §5.3. Include exact external thread identity,
last 20 group messages within 24 hours, purge on disconnect, no unsolicited turns, real
attachment ownership and accounting, vendor-created ids for loop suppression and health
events. Require L18 and L25 consumers to prove delivery again in M7.

### 3.6 Wave 4 — transport and UI

- Implement both production and mock handlers and add each to the shared contract
  matrix. Exercise a successful command, invalid input, stale state, principal refusal,
  change sequence, stream cleanup, reconnection and missing capability as applicable.
  Compare expected errors to actual desktop successes. Stub refusals do not count.
- L30 row 17 keeps drawer, log, prefill and dialog state. Replace both store reads,
  both reads in `ToolsSection` and one each in `SkillToolsField`, `ProfilesGroup`,
  `use-profile-faces` and `IntegrationsSection`. Page MCP lists. Remove fake connect,
  test and log generators from production. Recount legacy hooks and update the ratchet.
- Cover every L15 §9 and L16 §9 item. Exercise onboarding and import review, launch
  kind, scope, registry, runtime consent and progress, log streaming, tool diffs, App
  blocks, auth and issuer dialogs. Cover catalogue search, grants, account details,
  activity, region, host risk, separate API credential, Git account warnings, manual
  revocation, hardware and vendor limitations, Webhooks navigation and request links.
  Retain alternatives for later deliveries with an explicit availability state.
- Use L30 queries, invalidation and commands. Exercise empty, retry, missing capability,
  stale responses, rollback, cancellation, keyboard access, reduced motion and both
  languages. Test desktop reload, Core restart, web mock transport and real attach.
  Check secret scans after forms close. Fixtures stay out of production bundles.

## 4. Security and review

Run threat-focused reviews of launch and supply chain, OAuth and vault, tool authority
and policy, storage and cross-module lifecycle, frames, renderer and evidence. Keep separate
reviewers from implementers. Inspect every credential sink with positive-control canaries
in database, logs, events, streams, model inputs, child arguments and environment, errors,
diagnostics, browser storage, App messages and bundles. A secret intended for a configured
server may reach only the reviewed destination and field. Fuzz RPC and JSON-RPC bounds,
imports, redirects, external URLs, names and schema changes. Verify no live vendor egress
in default suites.

Record up to three adversarial rounds. Track every finding with severity, failing test,
fix commit and passing regression. Repeat composed evidence for production defects.
Reserve round three for blockers. If a blocker survives, keep M5 open, write options and
a recommendation in `decisions-pending.md` and continue only independent work.

## 5. Merge, verification and exit

### 5.1 Execution and budgets

Serialize installs, formatting, builds and tests. Limit local test concurrency to at most
eight workers, preserving lower settings, complete test selection and CI settings.
Integrate one branch at a time with a green `pnpm check` per merge. Record SHA, command,
environment, duration, exit status, counts and skips. Investigate failures under load.

Measure cold boot with no server spawned, idle CPU, 500-tool session listing (≤ 5 ms),
cached registry search (≤ 50 ms), catalogue parse (≤ 5 ms) and the 100-entry, 200-account
list (≤ 20 ms). Report actual timings and regressions against L15/L16 §8. Keep an owner
and reproduction for every miss.

### 5.2 Exit gate

- [x] Reconcile all 96 identifiers with exact test names, outcomes and later producer
      variants. Run `pnpm spec:coverage --report`, preserve earlier evidence and account
      for all 71 verification lines, with explicit reasons for unavailable facts.
      The [criterion index](m5-acceptance-evidence.md) records 91 tested identifiers and the five remaining assignments. The [71 verification entries](../testing/verify-log.md#m5) include 17 that could not be confirmed.
- [x] Confirm the six required paths and the catalogue check per L16 §5.2 and AC 14.
      Separate public probe, job, external authenticated smoke and configured deployment
      evidence. Record remaining external dependencies without substituting mock success.
      The [public replay](../research/integrations/verification.md#public-recheck-on-december-17-2026) matched 39 records and all six required paths. The account and deployment checks remain external.
- [x] Verify migration upgrades, authority resets, composed scenarios in §3.5, S8 on three
      OSes, security scans, real frame e2e, platform-specific launch and measured budgets.
      The [composition evidence](m5-reports/composition.md) and [platform runs](m5-reports/exit.md#hosted-commands) cover the three operating systems. [Budget misses](m5-reports/list-performance.md#integrated-measurement-at-c7819362) carry to M11.
- [x] Count real and mock procedures, capabilities, both contract legs, typed refusals,
      live successes, row 17, the other 31 store classifications and legacy service calls.
      The [matrix](m5-contract-evidence.md) records 361 responses per leg, including three test hooks. The [store table](m5-reports/renderer-coverage.md) counts 24 of 32, including row 17.
- [x] Complete review and fix every finding with a regression. No open blocker or major
      issue. Keep the evidence for each round and the residual manual checklist.
      [Round three](adversarial-m5-round3.md) confirmed all nine corrections from round two and found no blocker. The [first round](adversarial-m5-round1.md) preserves reconstructed counts and known gaps.
- [x] Run three consecutive `pnpm check` passes, `pnpm format:check`, `pnpm build`,
      `pnpm test:contract:real`, `pnpm e2e -- --trace off` and `xvfb-run -a pnpm e2e:electron`
      on Linux or the native Electron run on a desktop. Check release bundle separation.
      The [local results](m5-reports/exit.md#local-commands) include three consecutive runs with 6,999 passes each and both bundle checks.
- [x] Verify all four CI jobs on the cited commit, including actual sandbox step results.
      Preserve the distinction between a run and a skip. Recheck any later commit.
      All four [jobs](https://github.com/ryan-mf-eloy/koda/actions/runs/50098037619) passed. The sandbox ran on Linux and macOS. Windows skipped that step and ran the batch fixture.
- [x] Update affected specs and decisions with code, ADRs, architecture, README, evidence,
      verification log, manual checklist, handoff and Portuguese milestone report.
      Reconcile every pending row before recording closure and publishing the clean branch.
      The [handoff](handoff.md) and [evidence map](m5-reports/exit.md#gate-evidence) link the current decisions, user guidance and outstanding producers in §5.3.

### 5.3 Later producers and retests

A primary assignment remains visible until its full proof exists. Test the available
boundary now. Record a concrete future test when its producer does not yet exist.
A fake principal, fixture connector or typed refusal never certifies a later product.

| Milestone | Required follow-through                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M6        | Real CLI bridge and project roots for L15 AC 15, L09 AC 76 and L08 AC 43 forge dispatch uncertainty. Recheck L16 AC 12/18 in Git profiles and forge operations. L16 AC 27/28 require native connectors and a real isolated Postgres instance with parser, TLS, extended query, read-only, timeout and class tests. Deliver Gmail, Calendar, Drive, YouTube, Dropbox, Microsoft, Zoom, Shopify, Trello, Bitbucket, Postgres, regional Intercom REST and Vercel token support. Repeat R548 with native changes and export fields. |
| M7        | L06 AC 54/59, L09 AC 25/56/57/61/62/76/77 and L16 AC 32/33/35/40 with actual Telegram, Discord and WhatsApp intake adapters against fakes, paired delivery, routine and automation consumers, vendor loop suppression and attachments. Repeat L15 AC 5 and L16 AC 16/21/37 with the durable inbox. Exercise L28 S15, Webhooks destination, task unlink before cascade and daily retention.                                                                                                                                      |
| M10       | L15 AC 18 on the paired PWA, AC 32/33/37 on real host transport, L16 AC 25/30/31/39 on agentless and remote Core paths. Verify routing, per-host credentials, short-lived tokens, offline retry, acknowledgement loss, key mismatch, sibling grants and owed revocation. Repeat device approvals and widening checks on the encrypted channel.                                                                                                                                                                                  |
| M11       | L16 AC 14 pre-release network run and AC 20 on configured metadata, manual M25 with real accounts, L15 AC 31 on stock Ubuntu (M21), packaged runtime integrity, process cleanup and release security checks. Preserve M5 automated fixture and platform evidence.                                                                                                                                                                                                                                                               |
