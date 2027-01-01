# OAuth composition and verification

## Composition

Re-export `createConnectionTransport`, `ConnectionTransportDeps` and `listenOAuth`
from `core/provider-net/connections` through the provider network index.
Pass `{ clock, proxy }` from the host. Inject its returned transport as `net` into
OAuth, launch, the SDK dialer and the native clients. Pass the listener separately.
The optional resolver and test CA are for fixtures. Close the transport last.

Re-export `createMcpAuthorization`, `McpAuthorizationDeps`, `OAuthManager`,
`OAuthMethod`, `DeviceMethod` and `AdoptedGrant` from `core/mcp/oauth` through
the MCP index. Construct once per Core using the shared database, feed, events,
clock, ids, logger, secrets, cryptographic random bytes, server-source external
opener, transport and listener. Inject launch's `oauthServer` and
`confirmOAuthOrigin` lazily. Resolve account drafts from a trusted catalogue
and the initiating connection. Keep the deployment CIMD constant unset.
No public registration is enabled by this fixture.

Use `auth.headers(target, signal)` immediately before sending to the reviewed
resource. After a 401 pass the original Headers to
`auth.refresh(target, rejected, signal)`. During a model call, forward the
challenge to [the sign-in adapter](sign-in.md). The local client owns the
MCP stream after it explicitly requests authorization. On disconnect
call `cancelClient(clientId)`. On resource removal
stop new leases, await `revoke(owner)`, then remove the server or account.
Call `revokeAll()` for wipe and `close()` before database shutdown.

## Account handoff

- `authorizeAccount(target, method, caller)` receives the exact method from
  the catalogue entry and returns a flow id. The account target carries its
  reserved account id and the exact reviewed resource, entry and scopes.
- The account service handles device prompts and polling. Pass its successful,
  guarded response directly to `stageDevice(target, method, response, caller)`.
  Never send an access token to the renderer.
- Wait for `authFlow({ flowId }, caller)` to complete. Use
  `pendingHeaders(flowId, resource, caller)` only for the identity probe.
- After identity verification, call `adopt(flowId, accountId, caller, commit)`.
  The synchronous callback receives the writer and
  `{ grantId, clientId, scope, expiresAt }`. Insert or validate the matching
  account inside that transaction. OAuth updates its reciprocal pointers.
  Recheck reconnect identity, cancellation and duplicate ownership in the
  callback. Throwing rolls back both updates.
- If identity verification fails, call `discard(flowId, caller)`. Unclaimed
  credentials expire after ten minutes. Do not call vendor revocation when
  adopting a duplicate identity, which could invalidate its new credential.

## Local evidence

The shared queue recorded the transport, callback, protocol and flow regressions
in `m5-oauth-red-net`, `m5-oauth-callback-red`, `m5-oauth-protocol-red`,
`m5-oauth-flow-red`, `m5-oauth-flow3` and `m5-oauth-retire-red`.
The last failure reproduced reuse of a retiring client during remote deletion.
The combined rerun `m5-oauth-flow6` passed 107 tests in nine files with a
limit of eight workers, Core type checking and ESLint with complexity capped
at 14. This includes a catalogue-bound CIMD exchange on port 47613.
The fixture uses real loopback HTTP, SQLite and vault operations with a
simulated browser, resolver and authorization service. Live vendor, proxy
deployment, OS browser handoff and integrated desktop checks remain outside
this isolated run.
