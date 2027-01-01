# M5 signed inventory reads

## Composition

Use `createCoveredSigning` from `core/api/compose/covered` and pass the signing
adapter and `secrets.rowMac.reader` to `toolCoveredWrites` from
`core/api/compose/tools`. `ToolCoveredWrites`, `ToolPermissionRow` and
`ToolPermission` are exported by `core/tools`. Keep `checkMissing` on the
inventory. After availability callbacks, pass the current matching rows with
their live classes and origin to `effectiveMany` once. The result has the same
order and length. A null entry disables that tool. If batching is unavailable,
use the existing point read. Discard the array after this projection and read
again at dispatch. See [ADR 0117](../../adr/0117-signed-inventory.md).

## Measurements

The isolated fixture on b363c047 used a temporary migrated SQLite database,
a real unlocked reader, 500 dynamic definitions and one native search tool.
Each run took 40 warm samples with a single worker. All times below are p95
milliseconds. The session fixture on this base projects the inventory twice.

| Run                                           | Discovery | Session |
| --------------------------------------------- | --------: | ------: |
| m5-macperf-red, before reuse                  |     11.66 |   22.90 |
| m5-macperf-green, prepared point queries      |      9.15 |   16.54 |
| m5-macperf-batch-overlay, batch adapter       |      4.67 |    7.57 |
| m5-macperf-batch-verify, batch adapter repeat |      5.05 |    8.06 |

The batch measurements used a fixture bridge from a fixed inventory to the
production adapter. The fixture built the input array before sampling and
recomputed the permissions inside each measured inventory. The integrated
registry, full model request, other platforms and the L15 session budget
remain separate checks. The measured session exceeded 5 ms on this base.

## Regression checks

The initial preparation test observed 1,000 SQL preparations in 500 reads.
The regression now requires at most two. The four new batch cases failed on
the point-only reader in m5-macperf-batch-red. The reader suite also covers a
second connection, rollback, locked and unlocked reads, stale generations,
a bad middle input, query failure, multiple restrictions and revocation.

The point-read validation (m5-macperf-validation) passed 271 tests. The final
batch validation (m5-macperf-batch-final) passed 278 tests across 21 files with
eight workers, including composed permission recovery and registry tests. Core
type checking and lint passed. The extra complexity check flagged only unchanged
functions, `missing` and `localShell`.
