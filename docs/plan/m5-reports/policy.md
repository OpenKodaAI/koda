# Integration policy handoff

## Composition

Import `createIntegrationPolicy`, `IntegrationPolicyDeps` and `PolicyTool` from
`src/core/integrations`. Supply the live catalogue, view projection, L03
covered-row operations, untrusted-text wrapper and identity probe. Share the
result across the access checks, four commands and L10 `agentGrants` port.
Use the same vault anchor for agent permission edits and for budget copies.
Agent removal must retire the affected grant keys. Disconnect must invoke
`removeAccount` and delete both account secret owners in the supplied writer.

The API form uses `integrations.apiCredential` and one secret named `token`.
Validate the credential against the selected provider and site. Return only
identity, exact scopes and permitted HTTPS origins. Keep the `:api` owner
out of host bundles. Apply `requireApiScopes` at use and keep origin checks
at the network boundary.

Use `classify` for catalogue rules and `expose` for each agent and definition.
Pass the vendor name, original schema, expected definition hash and all raised
classes. Repeat `route` with the original arguments for the guardrails
`ToolFacts.integration` callback and before dispatch. Use its selected account
and returned arguments. A missing grant or an unavailable account must deny.
Verify the provider and its definition have stayed the same after approval.
Attach the delivery account on external runs. Compute `replyInPlace` only
from trusted delivery, artifact and rate records. Supply the conversation ID
for the external folder and the actual weak runtime rows for `externalAccess`.

## Evidence and remaining checks

- Local tests use temporary migrated databases, a real vault with synthetic
  inputs, approved MCP rows, an injected identity probe and the agent,
  budget and guardrails services. Earlier failures are recorded in
  `m5-pol-red1` through `m5-pol-red6`. The final regression cases in
  `m5-pol-joint4` exercised the public entry point, form purpose and a device
  attempting a reply exception while switching access off. The integrated run
  `m5-pol-joint5` passed 549 tests including approval expiry, duplicate answers,
  cancellation and resuming an interrupted step. The Bash grammar property
  suite requires Linux. After correcting a missing type import, `m5-pol-finish`
  passed Core type checking, 19 policy tests and lint. Both runs used a
  maximum of eight workers. The complexity check identifies
  two unchanged functions above 12, `columnsOf` and `target`.
- L16 AC 6, 7, 8, 9, 15, 16, 22, 26, 29, 33 and 34 cover policy decisions.
  Verify discovery and review batching, actual downstream Slack arguments,
  credential isolation on hosts and final dispatch in production composition.
- L09 AC 7, 25, 56, 57, 61, 62, 76 and 77 cover the decision boundary.
  Repeat the external cases with real CLI roots in M6, paired delivery,
  session history, mention handling, memory, skills and attachments in M7.
  Repeat device and host checks on encrypted channels in M10. No live
  account, real vendor, remote host or packaged app was used here.
