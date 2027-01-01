---
name: db-migration
description: Add a hand-written SQL migration to the Core database (src/core/db/migrations) - timestamp id, STRICT tables, checksum rule, registration and tests. Use whenever a module needs a new table, column or index.
---

# Add a database migration

Rules: L02 §2.1 (conventions), §5.4 (migrations), ADR `docs/adr/0004-hand-written-migrations.md`.
Runner: `src/core/db/migrate.ts`. Example: `src/core/db/migrations/20261211000000_kernel_init.ts`.

## 1. Never edit an applied migration

The checksum is `sha256(id + "\n" + sql)` (`migrationChecksum` in `migrate.ts`). Changing the `id`
or a single character of `sql` of a migration that has shipped makes every existing database refuse
to open with `db.migration_tampered`. Comments outside the `sql` string are safe to edit. Fix
mistakes with a new migration. There are no down migrations and no `up(tx)` functions.

## 2. Create the module

File `src/core/db/migrations/<YYYYMMDDHHmmss>_<module>_<slug>.ts`. The id must match
`^\d{14}_[a-z0-9]+_[a-z0-9_]+$`; use the current UTC time so it sorts after every existing id.

```ts
import type { Migration } from './types';

/** What it creates and which L-doc section defines it. */
export const providersInit: Migration = {
  id: '20261215093000_providers_init',
  sql: `
CREATE TABLE provider_connections (
  id         TEXT    NOT NULL PRIMARY KEY,           -- prv_<ULID>
  name       TEXT    NOT NULL,
  enabled    INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  meta       TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(meta)),
  rev        INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX provider_connections_name ON provider_connections (name);
`,
};
```

Conventions (L02 §2.1): every table `STRICT`; ids `TEXT` prefixed ULIDs (`src/contracts/ids.ts`);
time `INTEGER` UTC ms; money `INTEGER` micro-USD; booleans `INTEGER` with `CHECK (x IN (0,1))`;
JSON `TEXT` with `CHECK (json_valid(x))`; mutable entities carry `created_at`, `updated_at`, `rev`;
soft delete is `archived_at INTEGER NULL`; foreign keys declared with the owner's `ON DELETE` rule;
tables indexed by FTS5/`vec0` get an explicit `INTEGER PRIMARY KEY`. Take columns from the owning
L-doc §2 table exactly. A migration touches only its own module's tables.

## 3. Register it

Add it to `MIGRATIONS` in `src/core/db/migrations/index.ts`. Order in the array does not matter;
the runner sorts by id and rejects bad or duplicate ids.

## 4. What the runner does (do not reimplement)

`runMigrations` refuses unknown applied ids (`db.newer_than_app`) and changed checksums, then for a
non-empty database checks free disk (`size × 1.1 + 256 MiB`), writes the pre-migrate backup
`backups/pre-migrate/<ts>_<head>_<appVersion>.db` (newest 3 kept), and applies each pending
migration in its own transaction followed by `PRAGMA foreign_key_check`.

Long data changes (> 1 s on a 1 GB DB, or not expressible in SQL) are a fast schema migration plus
an idempotent `jobs` backfill keyed by the migration id (L02 §5.4); the `jobs` table is created by
`20261214000000_kernel_m1`.

## 5. Drizzle schema (planned, not in code yet)

L02 §5.4 and ADR 0004 §2 say each module declares its tables in `src/core/<module>/schema.ts` with
Drizzle table builders, and a test compares the migrated `sqlite_schema` with that declaration.
Neither a `schema.ts` nor that test exists yet. If you introduce the first one, add the
schema-equality test with it. Never use `drizzle-kit` (removed; it cannot emit `STRICT`).

## 6. Tests

Follow `src/core/db/migrate.test.ts`:

- On a fresh temp DB (`tempDir`, `testKernel`, `openDb`, `runMigrations` with
  `[...MIGRATIONS]`), the new tables exist and `select sql from sqlite_schema where name = ?`
  ends with `STRICT`.
- Constraint checks reject bad rows (a `CHECK`, a foreign key).
- Running the migrations twice applies nothing the second time.
- In the owning module, behaviour tests use the migrated temp DB (see `add-core-module`).

Then `pnpm check`.
