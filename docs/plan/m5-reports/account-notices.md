# Account and MCP failure delivery

## Composition

Use `accountNotices(k, () => inbox)` from
`src/core/api/compose/m5-account-notices.ts` as the account manager's `notify`.
The callback writes only connected-token warnings. Pass
`checkChallenge: auth.checkChallenge` to `createMcpDialer` alongside `headers` and
`refresh`. Use `buildMcpAuth` from `src/core/api/compose/m5-auth.ts` to expire the exact
account grant inside the OAuth writer. The existing inbox consumer handles the durable
events. Keep one consumer per database. See ADR 0113 and R1860.

## Evidence

- `m5-inb-red1` reproduced seven gaps with the original code, including missing
  failure items, missing translations, a silent runtime failure, the terminal HTTP
  challenge and a still-connected account after grant rejection.
- `m5-inb-check1` reproduced rotation of an identical replacement token and duplicate
  prompts for both account and standalone sign-in, with a live or delayed consumer.
  The same run exercised the managed rejection and rejected refresh paths.
- `m5-inb-check2` passed the generation and decision cases. It reproduced a stale
  failure title when the same account changed from error to expired.
- `m5-inb-verify` passed 217 tests in 31 files with eight workers, Core type
  checks, scoped lint, the complexity threshold of 15 on connection handlers,
  formatting and the spec coverage ratchet. Grouped failures retained their count
  and showed the current account status.
- The integration tree at `a73b364c` already requires the transport challenge check
  and tests the exact sent headers for terminal 401 and 403 responses. Preserve
  that transport when integrating. The local base predates it.

## Deployment boundaries

No migration or contract change. Existing consumer cursors continue from their
stored position. There is no historical backfill before the cursor. Restart tests
recreate the consumers over the same SQLite database. The sign-in overlap cases
exercise the stored decision and event pair. The actual run and tool-review
suites run separately. Full application composition, headless RPC, release builds
and independent verification belong to the integration lane. No live vendor was
contacted.
