# Connected search through Core RPC

The test uses `searchFixture` from `src/core/api/compose/runner-search-fixture`
and an SDK stdio server in `test/fixtures/mcp-launch/s8-search.mjs`. Each peer
writes to its own temporary working directory. The fixture simulates provider
capabilities and streamed replies over loopback. It does not replace search
discovery, policy, tool dispatch or usage recording.

A signed read override replaces the stdio transport default. A second operation
declares destructive behavior, which must survive the same override. The trace
records the operation and arguments before returning structured results. This
distinguishes an unauthorized disclosure from a failed or discarded result.

The scenarios cover local agent scope. They do not exercise OAuth account
selection, external messages, live providers or renderer interaction.

The composition path is `searchPeers` in `m5-search-peers`, installed by
`m5-connections` and passed to `runnerSearch` by `runner-web`. The four
cases in `m5-search-client3` passed locally with an eight-worker ceiling.
They checked exact arguments, scope, audit identity, citation provenance,
untrusted content, token cost, no native fee on fallback, withdrawal before
dispatch, denial and typed native failure. The scoped lint run passed with
complexity capped at ten.
