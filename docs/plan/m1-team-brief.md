# M1 implementation team: shared brief

Every implementer of an M1 package reads this first, then `AGENTS.md`, `docs/spec/logic/L00-overview.md`,
`docs/spec/logic/RECONCILIATION.md` (R98 above all) and its own package section in
`docs/plan/m1-work-breakdown.md` §3. The package section lists the goal, the owned directories, the
ports and the acceptance criteria (ACs) in scope.

## State you start from

- Contract 0.2 is **frozen**: `src/contracts/**` holds every M1 entity, procedure, metadata entry,
  error code, topic, event and host-bridge message. The eight M1 migrations are in
  `src/core/db/migrations/`.
- `src/core/api/routes/<module>.ts` holds one handler per procedure. All but four throw
  `rpc.not_found` through `notImplemented(path)`. Each routes file declares the facade interface
  its module must offer; `router.ts`, `compose.ts`, `boot.ts`, `interceptor.ts` and `access.ts`
  assemble and guard them.
- Test helpers: `src/core/db/testing.ts` (`migratedTestDb`) and `src/core/api/testing.ts`
  (`openTestCore`, `fakeHostBridge`, `testKeyWrapper`, `fakeGitConfig`, `fakeOsUser`). Only
  `*.test.ts` files may import them.
- `pnpm check` is green. Keep it green.

## Rules of the team

1. You work in your own git worktree. Run `pnpm install --offline` first (fall back to
   `pnpm install`). Commit there, in small commits, one concern each; do not push, do not merge,
   do not touch other branches. End every commit message with the two trailer lines your task
   prompt gives you.
2. Edit only the directories your package owns, plus:
   - your `src/core/api/routes/<module>.ts` (replace stubs with calls into your facade, and grow the
     facade interface there);
   - one clearly delimited block in `src/core/api/compose.ts` that builds your module (keep it
     small: call a `create<Module>(deps)` factory exported from your `index.ts`). The coordinator
     resolves merge conflicts in that file. P1 owns the rest of `src/core/api/`.
3. Frozen for you: `src/contracts/**`, `src/core/db/migrations/**`, `package.json`, the lockfile,
   lint/TS/Vitest configs, `AGENTS.md`. If you need a change there, do **not** edit: finish what you
   can, and list the exact change and the reason in your report. Do not work around a missing
   contract field by widening types.
4. Other modules are reached through ports you declare in your `ports.ts`, with a fake in your
   tests. Never import another module's implementation.
5. Spec first. Behaviour comes from the L-doc. Where the L-doc is silent or wrong for M1, make the
   narrowest choice, edit the L-doc section in the same commit, and list it in your report.
   Nothing a later milestone owns is built early; a procedure whose behaviour needs a later
   milestone keeps its stub.
6. Core code: time from `kernel/clock`, ids from `kernel/ids`, no `Date.now()`, `Math.random()` or
   `setTimeout` in logic; Zod at every boundary; `KodaError` with a catalogued code; message keys,
   never prose; secrets never in logs, events, errors or RPC results; files under about 250 lines;
   named exports; no `any`.
7. Every AC in scope gets a test whose name starts with the AC id, e.g.
   `it('L10 AC 3: …')`. An AC you cannot cover is listed in the report with the reason.
8. New user-facing strings: Core packages do not edit renderer locale files. List each key with
   its English and pt-BR text in the report. (Error codes already have strings in
   `src/renderer/src/shared/i18n/errors/`.)
9. Contract suites (`test/contract/<module>.contract.ts`) wait for the harness of package R1; Core
   packages do not write them now.
10. Before reporting: `pnpm check` and `pnpm format:check` pass in your worktree.

## Report (your final message, and the same text in `REPORT.md` at the root of your worktree, uncommitted)

- branch name and the list of commits;
- ACs covered, by id, and ACs not covered with the reason;
- facade and ports you offer, ports you consume through fakes;
- changes you need in frozen files;
- spec edits you made;
- strings to add;
- the last lines of `pnpm check`.
