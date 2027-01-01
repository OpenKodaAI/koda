# M5 account lifecycle

## Composition

Import `createIntegrationAccounts`, `AccountManager`, `AccountContext`,
`IntegrationAccountDeps`, `ActivityInput` and `Preview` from
`src/core/integrations/accounts`. The factory implements the account RPC
service. Inject the shared DB, domain bus, feed, clock, IDs, secrets, catalogue,
policy, OAuth manager, OAuth transport, native connector, CLI resolver, guarded
media and blob stores. Bind the secure form target and caller before dispatch.
Account forms use `integrations.connect` or `integrations.client`. Agent selection
and the secondary API credential stay with policy.

- `mcp.stage(ctx, resource, caller)` receives an ephemeral context including
  the pending bearer or claimed form fields, original method index, reviewed
  origin, region and signal. Keep this internal to Core. Validate tool and
  identity data before adoption. Bind tools to the final account in
  `Preview.commit(tx, accountId)`; it can differ from the staging owner on
  duplicate identity. `Preview.close()` releases staging resources.
- Supply `mcp.test`, `mcp.stop`, `revokeHost`, `onAccountRemoving` for dependent
  records and `notify` for transactional inbox delivery. The OAuth manager
  supplies `detach` for local removal and `revokeOnly` for wipe.
- Wrap routed calls in `withActivity` with raw tool name and routing IDs only.
  Pass the signal from `nativeContext` to the operation. Never serialize this
  context. Use `getForgeCredential` for exact HTTPS forge hosts.
- Schedule `checkIdle` and call `review(accountId, document)` with trusted
  registration metadata. Call `cancelClient` on client loss and `close` at
  shutdown. Wire `revokeAll` once for integration wipe, without double-revoking
  the same grants through a generic MCP sweep.

## Activity messages

All keys below use the prefix `integration.activity.`. The title parameter is
the tool name. Result is a separate field.

| Key              | English template                     |
| ---------------- | ------------------------------------ |
| connected        | Account connected                    |
| refresh_failed   | Account refresh failed               |
| revoked          | Revocation attempted                 |
| tool_call        | Called {title}                       |
| pr_opened        | Opened a change request with {title} |
| pushed           | Pushed a branch with {title}         |
| review_submitted | Submitted a review with {title}      |
| job_rerun        | Reran a job with {title}             |

## Evidence and limits

The focused Node cases cover L16 AC 3–5, 10–13, 17–19, 21, 23–24 and 36–38
at the account boundary. They exercise temporary SQLite, vault ownership,
fake time, loopback OAuth, injected device responses and simulated adapters.
The first activity case exposed an invalid feed topic (`m5-acc-act-red`,
corrected in `m5-acc-act2`). The first combined check found lint and type
errors (`m5-acc-all1`). `m5-acc-all2` passed all 53 cases, Core type checking
and ESLint with complexity capped at 14. The queue reported eight Vitest workers.
Two further cases reproduced early credential release during an identity
probe outage (`m5-acc-rotation-red`) and an out-of-order host revocation
(`m5-acc-revocation-red`). After both fixes, `m5-acc-all3` passed all 54
cases in nine files, ESLint with the same limit, and Core type checking.

The native identity endpoint, real vendor behavior, host delivery, actual OAuth
detach and non-deleting wipe adapters, secure form target binding, scheduler,
inbox and renderer need composition verification. AC 12 exposes a removal hook for
dependent records. The Git profile warning belongs to the Git
owner. AC 17 persists the reason for the dialog. AC 24 checks the sign-in
error boundary. Run engine waiting input and vault holds, external navigation,
dialog actions, full project checks and end-to-end coverage remain central.
