# M5 storage and lifecycle

## Composition

Import `createMcpLocks` and `mcpStoragePaths` from `api/compose/m5-storage`.
Pass `createMcpLocks(k.db, storage.blobs)` as the launcher's locks and spread
`mcpStoragePaths(k)` into its dependencies. The root contains packages, runtime,
cache, temp and server data for one canonical profile. Logs use the profile's
data directory. Lock references belong to server writes. A failed review
leaves only ordinary zero-reference bytes eligible for collection.

Supply `buildStorage` with late `m5.stopMcp`, `m5.mcpRevokeAll` and
`m5.integrationsRevokeAll` closures. Stop clients first. Each revocation owner
reports its own grants exactly once. The storage module deletes the profile
after revocation and derives its path again on interrupted wipe recovery.

## Verification scope

Local tests use disposable directories, SQLite, synthetic credentials and
offline launcher fixtures. Native Windows junction handling, real vendor
revocation and release builds need separate evidence. A failed-start restore
keeps a forensic copy when the previous database cannot be read. Reopening
after a verified same-machine re-sign remains a separate L03 gate.

## Local evidence

The initial queue runs were `m5-st-locks-red`, `m5-st-backup-red`,
`m5-st-review-red`, `m5-st-review-red2` and `m5-st-wipe-red`. The lock
adapter was absent. Detached databases kept runtime rows, active consent and
account bindings. Cleanup missed the external profile and asynchronous stop
failure. The follow-up `m5-st-wipe1` reproduced truncation through a hard link.

The final `m5-st-full3` run passed 278 tests across 34 files with eight
workers. The Windows batch test was skipped on macOS. The same run passed
Core type checking, lint on touched source and a complexity limit of 15 on
the new adapters and selected storage helpers. It exercised staged backup,
restore after failed startup, crafted archive import, foreign policy under a
locked vault, profile accounting, interrupted wipe and launch without consent.
The aggregate project checks and final application wiring are separate.
