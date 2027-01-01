# Spike S1: SQLite driver for Koda Core (`better-sqlite3` vs `node:sqlite`)

- Date: 2026-12-10
- Status: done
- Scratch project (not committed): `/tmp/claude-0/s/161458780641/scratchpad/spike-sqlite`

## Recommendation

**Use `better-sqlite3@13.2.0` with `drizzle-orm@0.45.4` (stable). Fallback: `node:sqlite`, which also passed every check but needs `drizzle-orm@1.0.0-rc`.**

Why:

1. **No dual-ABI problem any more.** `better-sqlite3` 13.x is an N-API addon (`NAPI_VERSION=10`). The npm tarball ships prebuilt binaries for 8 platforms in `prebuilds/`. It has no install script, no download step, and `"gypfile": false`. The _same file_ (sha256 `1a03a2916dd21092…`) loaded in Node 22 (ABI 127) and in the Electron 45 utilityProcess (Node 24, ABI 150). No `electron-rebuild` was needed. Running `@electron/rebuild` anyway, which `electron-builder` does by default, is a no-op: `binding.gyp` builds `type: none` when a prebuild exists, so it can't break the Node build used by tests.
2. **It works with the stable Drizzle release.** `drizzle-orm@0.45.4` (npm `latest`) has a `better-sqlite3` driver and migrator. It has **no** `node-sqlite` driver; that exists only in `1.0.0-rc.x`.
3. **Both drivers pass every other requirement** (WAL, FTS5, sqlite-vec KNN, read-only worker reader, perf), and they bundle the same SQLite 3.54.1. `node:sqlite` is still Experimental on Node 22: it prints `ExperimentalWarning` in Vitest. Its SQLite version is also tied to the runtime, so tests (Node 22) and production (Electron's Node 24) can drift apart.

**Fallback / migration path:** move to `node:sqlite` with `drizzle-orm/node-sqlite` once Drizzle 1.0 is stable, or sooner if `better-sqlite3` prebuilds stop covering a target. Every requirement already passes on `node:sqlite` with `drizzle-orm@1.0.0-rc.6` in both environments, so switching is a driver swap. We would also have to run `drizzle-kit up` once, because 1.0 uses a different migration folder format (see Gotchas).

## Exact versions tested

| Component                          | Version                                                        |
| ---------------------------------- | -------------------------------------------------------------- |
| Node (Vitest / CLI)                | 22.23.5 (`process.versions.modules` 127, N-API 10)             |
| Electron                           | 45.7.0 (embedded Node 24.23.0, modules 150, N-API 10)          |
| better-sqlite3                     | 13.2.0 (bundled SQLite 3.54.1, `ENABLE_FTS5=1`)                |
| node:sqlite                        | built into Node 22.23.5 and Node 24.23.0, both SQLite 3.54.1   |
| sqlite-vec                         | 0.1.9 (`sqlite-vec-linux-x64@0.1.9`, `vec_version()` = v0.1.9) |
| drizzle-orm / drizzle-kit (stable) | 0.45.4 / 0.31.11                                               |
| drizzle-orm / drizzle-kit (rc)     | 1.0.0-rc.6 / 1.0.0-rc.6                                        |
| @electron/rebuild                  | 4.2.1                                                          |
| @electron/asar                     | 4.3.4                                                          |
| vitest                             | 5.1.2                                                          |

Platform: linux-x64 (glibc). Electron was run headless under `xvfb-run -a … --no-sandbox`.

## Results

Legend: PASS / FAIL / n/a. "Node" means plain Node 22.23.5, run both directly and inside Vitest 5.1.2 (pools `forks` and `threads`). "Electron" means an Electron 45.7.0 `utilityProcess.fork()` child started from a minimal main script. The evidence column shows real output.

| #   | Requirement                                                                                   | better-sqlite3 / Node 22 | better-sqlite3 / Electron 45 utility | node:sqlite / Node 22      | node:sqlite / Electron 45 utility | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --- | --------------------------------------------------------------------------------------------- | ------------------------ | ------------------------------------ | -------------------------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Loads, no per-ABI build                                                                       | PASS                     | PASS                                 | PASS (ExperimentalWarning) | PASS (no warning)                 | b-s3: `13.2.0; SQLite 3.54.1` in both. Same file `node_modules/better-sqlite3/prebuilds/linux-x64.node`, sha256 `1a03a2916dd21092` under modules 127 and 150. node:sqlite: `SQLite 3.54.1` in both runtimes.                                                                                                                                                                                                                             |
| 1b  | Native binary relocated (asar.unpacked style)                                                 | PASS                     | PASS                                 | n/a (built in)             | n/a                               | `new Database(':memory:', { nativeBinding: '<tmp>/better_sqlite3.node' })` -> `3.54.1` in both                                                                                                                                                                                                                                                                                                                                           |
| 2   | WAL mode                                                                                      | PASS                     | PASS                                 | PASS                       | PASS                              | `PRAGMA journal_mode=WAL -> wal; -wal file present while open: true; reopened readonly -> wal` (all 4)                                                                                                                                                                                                                                                                                                                                   |
| 3   | FTS5                                                                                          | PASS                     | PASS                                 | PASS                       | PASS                              | `ENABLE_FTS5=1; MATCH 'agent*' -> ["Koda agents"]` (all 4), bm25 ranking works                                                                                                                                                                                                                                                                                                                                                           |
| 4   | Load sqlite-vec + KNN                                                                         | PASS                     | PASS                                 | PASS                       | PASS                              | `vec_version=v0.1.9; KNN k=3 -> [[3,0],[4,0.2],[2,0.2]]` (all 4)                                                                                                                                                                                                                                                                                                                                                                         |
| 4b  | Extension loaded from another directory (`…/app.asar.unpacked/native/vec0`, suffix-less path) | PASS                     | PASS                                 | PASS                       | PASS                              | `loaded Koda.app/resources/app.asar.unpacked/native/vec0.so (suffix-less path); vec_version=v0.1.9; KNN …`                                                                                                                                                                                                                                                                                                                               |
| 4c  | Extension path _inside_ an `.asar` (negative test)                                            | n/a                      | FAIL as expected                     | n/a                        | FAIL as expected                  | `…/fixtures/ext.asar/vec0.so.so: cannot open shared object file: Not a directory`. SQLite's `dlopen` can't see into an asar, so the extension **must** be unpacked.                                                                                                                                                                                                                                                                      |
| 5   | Drizzle stable 0.45.4 + migrator                                                              | PASS                     | PASS                                 | **FAIL (no driver)**       | **FAIL (no driver)**              | b-s3: `drizzle-orm 0.45.4: migrate x2 ok; select -> [{"id":2,"title":"b","body":"x"}]; sync tx count=3`. node:sqlite: `Cannot find module …/drizzle-orm/node-sqlite/index.js` (the 0.45.4 package has no `node-sqlite` entry)                                                                                                                                                                                                            |
| 5'  | Drizzle 1.0.0-rc.6 + migrator                                                                 | PASS                     | PASS                                 | PASS                       | PASS                              | `drizzle-orm 1.0.0-rc.6: migrate x2 ok; select -> […]; sync tx count=3` (all 4)                                                                                                                                                                                                                                                                                                                                                          |
| 6   | Read-only 2nd connection in a `worker_thread` alongside a writer (WAL)                        | PASS                     | PASS                                 | PASS                       | PASS                              | Node b-s3: `writer committed 752950 rows; reader did 33527 reads, saw 2090 distinct counts, busy errors=0; RO write rejected: SQLITE_READONLY`. Electron b-s3: `432050 rows; 59153 reads; 2926 distinct; busy=0`. Node node:sqlite: `877450 rows; 16544 reads; 1834 distinct; busy=0; RO write rejected: ERR_SQLITE_ERROR attempt to write a readonly database`. Electron node:sqlite: `506400 rows; 25315 reads; 2692 distinct; busy=0` |
| 7   | Perf (see below)                                                                              | PASS                     | PASS                                 | PASS                       | PASS                              | Medians of 5 runs                                                                                                                                                                                                                                                                                                                                                                                                                        |
| —   | Vitest 5.1.2 (`--pool=forks` and `--pool=threads`)                                            | PASS                     | —                                    | PASS                       | —                                 | `Test Files 1 passed (1) / Tests 2 passed (2)` for both pools                                                                                                                                                                                                                                                                                                                                                                            |

### Perf (median of 5 runs; file DB, WAL, `synchronous=NORMAL`, prepared statements)

| Runtime                           | Driver         | 100k inserts, 1 tx | `SELECT *` 100k rows | 10k point selects by PK |
| --------------------------------- | -------------- | ------------------ | -------------------- | ----------------------- |
| Node 22.23.5                      | better-sqlite3 | 99.0 ms            | **40.7 ms**          | **15.7 ms**             |
| Node 22.23.5                      | node:sqlite    | **76.7 ms**        | 81.4 ms              | 19.4 ms                 |
| Electron 45.7.0 (Node 24) utility | better-sqlite3 | 91.6 ms            | **31.6 ms**          | **17.1 ms**             |
| Electron 45.7.0 (Node 24) utility | node:sqlite    | **67.2 ms**        | 67.0 ms              | 23.8 ms                 |

Both drivers are well under any budget that matters to Koda. `node:sqlite` inserts about 25% faster. `better-sqlite3` reads about 2x faster on large result sets and about 20–40% faster on point lookups. Perf does not decide the choice.

## Commands used

```bash
cd /tmp/claude-0/s/161458780641/scratchpad/spike-sqlite
npm init -y && npm pkg set type=module
npm i better-sqlite3@13.2.0 sqlite-vec@0.1.9 drizzle-orm@0.45.4 drizzle-kit
npm i -D @electron/asar @electron/rebuild@4.2.1 vitest@^5.1.2
# drizzle 1.0 rc conflicts on peer deps with 0.45 -> separate sub-project
mkdir rc && cd rc && npm init -y && npm pkg set type=module && npm i drizzle-orm@1.0.0-rc.6 drizzle-kit@1.0.0-rc.6 && cd ..

# migrations (same 1-table schema in both)
npx drizzle-kit generate --name init                 # -> migrations-045/0000_init.sql + meta/_journal.json
(cd rc && npx drizzle-kit generate --name init)      # -> migrations-rc/<timestamp>_init/migration.sql + snapshot.json

# asar fixture for the negative test
cp node_modules/sqlite-vec-linux-x64/vec0.so fixtures/extsrc/ && npx asar pack fixtures/extsrc fixtures/ext.asar

# Node 22 runs
node checks.mjs better-sqlite3
node checks.mjs node-sqlite
npx vitest run --pool=forks test/ ; npx vitest run --pool=threads test/
node --no-warnings bench.mjs
node which-binary.cjs

# Electron 45 utilityProcess runs (NODE_OPTIONS here contains --use-openssl-ca, which Electron rejects)
E=/home/user/koda/node_modules/electron/dist/electron
env -u NODE_OPTIONS xvfb-run -a $E --no-sandbox electron-main.cjs better-sqlite3 node-sqlite
env -u NODE_OPTIONS xvfb-run -a $E --no-sandbox bench-electron.cjs
env -u NODE_OPTIONS xvfb-run -a $E --no-sandbox which-binary.cjs

# does electron-rebuild touch better-sqlite3 13?
npx electron-rebuild -v 45.7.0 -w better-sqlite3   # "✔ Rebuild Complete", build/Release contains only *.stamp files, no .node
```

Files in the scratch project:

- `checks.mjs`: all checks, with a driver adapter for each driver.
- `reader-worker.mjs`: the read-only worker-thread reader.
- `electron-main.cjs` + `utility-entry.mjs`: the Electron main script and the utilityProcess entry.
- `bench.mjs` / `bench-electron.cjs`: the perf runs.
- `which-binary.cjs`: shows which `.node` file loaded, and tests `nativeBinding` with a relocated copy.
- `test/drivers.test.mjs`: the Vitest wrapper.
- `rc/legacy-migrate.mjs`: the migration-format compatibility check.

## Gotchas found

1. **vec0 rowids must be BigInt in both drivers.** Binding a JS number fails: `Only integers are allows for primary key values on vec0` (better-sqlite3 `SQLITE_ERROR`, node:sqlite `ERR_SQLITE_ERROR`). Both drivers bind a JS number as REAL. Pass `BigInt(id)`, or insert with `CAST(? AS INTEGER)`. Pass vectors as `new Uint8Array(new Float32Array(v).buffer)`; the JSON text form also works.
2. **ASAR packaging:**
   - SQLite can't load an extension from inside `app.asar` (negative test 4c: `Not a directory`). Add `asarUnpack` entries for `node_modules/sqlite-vec-*/**` and `node_modules/better-sqlite3/prebuilds/**`.
   - In the packaged app, rewrite `sqliteVec.getLoadablePath()` with `.replace('app.asar', 'app.asar.unpacked')`, because it builds the path from `__dirname`.
   - Extension paths without a suffix work (SQLite appends `.so`/`.dylib`/`.dll`).
   - Not verified here: whether electron-builder 26's automatic "smart unpack" already catches `.node`/`.so` files. Configure `asarUnpack` explicitly anyway.
   - better-sqlite3 also accepts `nativeBinding: <path>` if the binary has to live somewhere custom (verified in both runtimes).
3. **Bundling:** keep `better-sqlite3` and `sqlite-vec` external in electron-vite (they're `dependencies`, which electron-vite externalizes by default). `lib/binding.js` resolves `../prebuilds/<platform>-<arch>.node` relative to itself.
4. **Platform matrix:**
   - better-sqlite3 13.2.0 prebuilds: darwin x64/arm64, linux x64/arm64, linuxmusl x64/arm64, win32 x64/arm64.
   - sqlite-vec 0.1.9 has **no windows-arm64** package, and that limits Windows-on-ARM whichever driver we pick.
5. **`node:sqlite` specifics:**
   - Prints `ExperimentalWarning: SQLite is an experimental feature` on Node 22.23.5, including when you only import `drizzle-orm/node-sqlite`. No warning was seen on Electron's Node 24.23.0.
   - Extensions need `new DatabaseSync(file, { allowExtension: true })` before `db.loadExtension()`.
   - The read-only option is spelled `readOnly`; better-sqlite3 uses `readonly`.
   - There is no `transaction()` helper, so use manual `BEGIN`/`COMMIT`/`ROLLBACK` (Drizzle's `db.transaction` covers this).
   - The SQLite version comes with the runtime: Node 22 in tests vs Node 24 in Electron. They match today (3.54.1), but nothing guarantees they keep matching.
6. **Drizzle:**
   - Stable `drizzle-orm@0.45.4` supports better-sqlite3 only. `node-sqlite` (driver + migrator) exists from the 1.0 beta/rc line (`1.0.0-rc.6` tested), which also still supports better-sqlite3.
   - Migration folders are not compatible across versions. The 1.0 rc migrator rejects a 0.x folder with `We detected that you have old drizzle-kit migration folders. You must upgrade drizzle-kit and run "drizzle-kit up"`. Moving to 1.0 later means running `drizzle-kit up` once.
   - With both drivers, Drizzle's SQLite transactions are synchronous: `db.transaction(tx => { …; return tx.select()…get() })` returned a value directly.
   - `drizzle-orm@1.0.0-rc` and `0.45` can't be installed side by side in one package (npm ERESOLVE on peer deps).
7. **`utilityProcess` lifecycle:** a utility child whose ESM entry has finished does **not** exit on its own while `process.parentPort` exists, so the first bench run hung. Call `process.exit()` or keep it as a long-lived service. `worker_threads` work inside a utilityProcess with both drivers.
8. **Electron env:** `NODE_OPTIONS=--use-openssl-ca` (set in this sandbox) makes Electron log `The NODE_OPTION --use-openssl-ca is not supported in Electron`. We unset it for runs.
9. **Repo note:** the Electron binary was not present in `node_modules/electron/dist` at first. Electron 45's `require('electron')` downloaded it lazily into the (git-ignored) pnpm store path. Nothing tracked in the repo was changed.

## Suggested Koda setup (from this spike)

```ts
// core/db/open.ts (utilityProcess and Vitest)
import Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';

const db = new Database(file);
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.loadExtension(sqliteVec.getLoadablePath().replace('app.asar', 'app.asar.unpacked'));
const orm = drizzle({ client: db });
migrate(orm, { migrationsFolder });
// readers: new Database(file, { readonly: true }) inside worker_threads; vec0 rowids as BigInt
```

electron-builder: `asarUnpack: ["node_modules/better-sqlite3/prebuilds/**", "node_modules/sqlite-vec-*/**"]`. No `electron-rebuild` / `postinstall` step is needed for better-sqlite3 13.
