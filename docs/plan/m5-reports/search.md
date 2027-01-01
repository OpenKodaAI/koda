# Connected web search

## Composition

Import `ConnectedSearchPort` and `SearchCandidate` from
`src/core/api/compose/connected-search`. Supply the port as
`webTools(k, { connectedSearch, ... })`. The native entry owns the alias.
The registry uses its ordinary dynamic lookup for the policy decision on
the selected name. Register that lookup and the producer together.

- `candidates({runId,agentId,sessionId})` returns the authorized inventory
  without opening a connection. Apply enabled state, approved hashes,
  effective classes, grants, account membership and current scope. Pass
  the original MCP input schema before account selection fields are added.
  Use the fully qualified model name for `name` and the server name for
  `tool`. The approved read must resolve to one server and account. A
  standalone MCP server has a null account.
- `call(candidate,args,ctx)` revalidates the binding and access when acquiring
  the lease and immediately before sending. Use the authenticated agent path
  and its activity records. Respect `ctx.signal`. Return the validated
  structured payload `{results: [{url,title?,snippet?,site?,published_at?}]}`.
  The search adapter discards supplied site names and derives them from URLs.

## Verification

`m5-se-red1` reproduced the missing fallback. `m5-se-green1` exposed three
regressions in the first implementation. An ordinary profile could replay
native evidence, a raw transport error reached the model and an older
approval could consume a later call with the same provider id. `m5-se-types1`
caught a mismatched fixture executor type. The expanded `m5-se-verify2`
suite passed those three regressions and caught the remaining profile check.
Native admission now consults the original profile even with a connected
option available.

`m5-se-verify3` passed 235 tests in 17 files with a maximum of eight workers,
Core type checking, ESLint and formatting. The new production modules passed
the complexity check at 15. The focused cases exercise L08 AC 2 and 6,
L09 AC 22 (URL recording), L09 §5.6.1 (delivery identity) and the R249
ordering and fee rules. The Linux egress portion of AC 22 belongs to the
sandbox suite.

## Limits

The composed test injects only the connected producer into the running Core.
It exercises SQLite, the SDK over loopback, the pipeline, audit, URL
provenance, taint, history and usage. The integrated MCP producer, account
activity and a live service are separate checks. Connected pricing is
unknown. The ledger receives no synthetic fee. See R1350 and ADR 0100.
