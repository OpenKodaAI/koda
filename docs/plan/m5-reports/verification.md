# M5 verification handoff

The [index](../../testing/verify-log.md#m5) preserves 71 original locations at
`3a4da74e` alongside current locations. L13 has 6, L16 has 50, L17 has 3, L18
has 11 and L28 has 1. Recheck current locations after integration. Of these,
54 confirm a specific observation and 17 identify an unavailable check. Neither
count measures authenticated connections. See [scope and follow-up](../../research/integrations/verification.md)
and R1610. No runtime, factory or contract changes are required.

- `m5-vl-baseline` runs the coverage report, offline `pnpm check:integrations`
  and Vitest for the marker gate, catalogue, contract and probe fixtures.
  The catalogue tests use `createIntegrationCatalogue` from
  `src/core/integrations/catalogue`. The report uses `checkIntegrations(baseline)`
  from `scripts/check-integrations-report.ts`. L16 AC 1 and the offline portion
  of AC 14 cover records and drift. L28 AC 22 covers the evidence validator.
  All 33 tests passed in five files. The report listed 71 M5 occurrences. Offline
  replay returned zero differences across 39 records. The required public paths
  selected method index 2 for both forges and 0 for Linear, Notion, Sentry and
  Hugging Face. The indexes are zero-based.
- `m5-vl-review` passed formatting but rejected a stale gate location. The parser
  skips the fenced L16 type and emits both references in the Trello row. Keep the
  type in the index as a code literal alongside the 70 unique gate locations.
  `m5-vl-final` repeats formatting, the coverage report and the ratchet.
  The catalogue has 39 vendor records and one link. The six required public paths
  need a separate live job record before release. No account smoke, deployed
  schedule, published issue, owner registration or host revocation was attempted.
  M6 owns native reads, M7 task and event tests, M10 host isolation and M11
  release checks including manual M25.
