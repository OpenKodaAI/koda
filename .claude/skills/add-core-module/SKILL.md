---
name: add-core-module
description: Create a new Core module under src/core/<module>/ (index.ts + ports.ts shape, wiring in core/api/compose.ts, tests with a temp database and the fake clock). Use when an L-doc introduces a module that does not exist yet.
---

# Add a Core module

The Core is plain Node ESM (`src/core/`). Existing modules: `kernel` (clock, ids, logger, bus,
errors, paths, config), `db` (L02), `api` (composition root, router, transports), `host` (process
entries). Every other module in L00 §3 (`providers`, `tools`, `secrets`, …) is still to be built.

## 1. Read first

- `AGENTS.md` rules 3–10, `docs/spec/logic/L00-overview.md` §3–§4, and the module's own L-doc
  (contract §3, state machines §4, rules §5, acceptance criteria §10).
- `src/core/db/` is the reference module: `index.ts`, `ports.ts`, one file per responsibility
  (`settings.ts`, `change-feed.ts`, `events.ts`), tests next to each file.

## 2. Shape

```
src/core/<module>/
  index.ts      the only public surface: factories and `export type * from './ports'`
  ports.ts      interfaces the module offers (and needs from other modules), no implementation
  <thing>.ts    one responsibility each, under ~250 lines
  <thing>.test.ts
```

- Factories take a deps object and return the port interface, as
  `createSettingsRepository({ db, feed, clock }): SettingsRepository` in `src/core/db/settings.ts`.
- Import only `../kernel`, `@koda/contracts/*`, and other modules' `index.ts` / `ports.ts`.
  `eslint.config.js` (`boundaries/dependencies`) rejects any other cross-module import, including a
  sibling's `testing.ts`. Never import `electron`, React or the renderer.
- Determinism (lint-enforced outside `kernel/`): time from the injected `Clock` (`clock.now()`,
  `clock.setTimer`), ids from `IdGenerator` (`ids.next('agt')` → `agt_<ULID>`; prefixes in
  `src/contracts/ids.ts`), no `Date.now()`, `Math.random()`, `setTimeout`.
- Errors: `throw new KodaError(code, { params, detail })` from `../kernel`. The code must exist in
  `src/contracts/errors.ts` (`ERROR_CATALOGUE`, coordinator-owned): ask for new codes.
- Writes: `db.write((tx) => { …; feed.append(tx, [{ topic, entityId, op }]) })` so the row and its
  change-feed entry commit together (L00 §4.6). Commands return `{ value, changeSeq }`
  (`CommandResult` in `src/core/db/ports.ts`). Domain events: `EventStore.append(tx, …)`.
- No user-facing prose: emit message keys with params (L00 §4.5).

## 3. Tables

If the module owns tables, follow the `db-migration` skill. The migration goes in
`src/core/db/migrations/` and touches only this module's tables.

## 4. Wire it in `src/core/api/compose.ts`

1. Import the factory from `../<module>` (its `index.ts`).
2. In `compose()`, build it after its dependencies (`db`, `feed`, `clock`, `ids`, `logger`, `bus`,
   other module ports), passing ports, never implementations, to consumers.
3. Expose what the router needs through `RouterDeps` (`src/core/api/router.ts`); add it to the
   `Core` interface only if tests or hosts need it directly.
4. Host-supplied side effects (network, filesystem outside the data dir, child processes) become
   optional fields of `CorePorts` with a production value in `src/core/host/runtime.ts` and a fake
   in tests. Shutdown work goes in `close()`, before `db.close()`.

## 5. Tests (Vitest `node` project)

```ts
import { MIGRATIONS, createChangeFeed, openDb, runMigrations } from '../db';
import { tempDir, testKernel } from '../kernel/testing';

const dir = tempDir();
const kernel = testKernel(); // FakeClock, memory log sink, deterministic ids, bus
const file = join(dir.path, 'koda.db');
const db = openDb(file, kernel);
runMigrations(db, {
  migrations: MIGRATIONS,
  appVersion: 'test',
  clock: kernel.clock,
  logger: kernel.logger,
  backupDir: dir.path,
  dbFile: file,
});
const feed = createChangeFeed({ db, clock: kernel.clock, bus: kernel.bus });
// afterEach: db.close(); dir.cleanup();
```

This mirrors `migratedTestDb()` in `src/core/db/testing.ts`, which other modules cannot import
(boundary rule). Move time with `kernel.clock.advance(ms)`; it fires due timers in order.

- Through the whole Core: `openTestCore()` (`src/core/api/testing.ts`) +
  `createInProcessClient(t.core)` (`src/core/api/client.ts`), as in `router.test.ts`.
- One test per acceptance criterion of the L-doc section you implement (name the criterion).
  Test behaviour and state transitions, not internals. Model calls use the fake model (L28).

## 6. Finish

`pnpm check` must pass. If the code differs from the L-doc, update the doc in the same change.
Contract, `package.json`, lockfile and lint/TS configs are coordinator-owned: report what you need.
