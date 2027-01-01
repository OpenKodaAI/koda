---
name: wire-feature-store
description: Move a renderer feature from mock data to Core data per L30 - replace a Zustand store's copies of Core data with query hooks and commands, answer the procedure in the mock Core, keep UI state in the store, handle unavailable/error states, and test it. Use when a Core procedure for a screen's data now exists.
---

# Wire a feature store to the Core

Spec: `docs/spec/logic/L30-renderer-data-layer.md` (renderer API §3, transports §5.1, mock Core
§5.2, view mappers §5.3, commands §5.4, cache §5.6, streams §5.7, store table §5.9).
UI rules: `CONTRIBUTING.md`, `docs/design-system.md`.

## 0. What exists today

- Everything a feature uses comes from `@/services`: `useQuery`, `usePagedQuery`, `useStream`,
  `useCommand`, `runCommand`, `readQuery`, `prefetch`, `seedCache`, `useConnection`. They are in
  `src/renderer/src/services/data/`. The cache, the invalidation by the change feed and the
  connection state machine are behind them, so a feature adds none of its own.
- The browser build talks to the mock Core (`services/mock-core/`). It answers the real contract
  with fixtures from `src/mocks/`. `services/mock-core/implemented.ts` lists what it answers.
- `services/legacy/work.ts` has the last reads of the old services: tasks, automations, inbox and
  skills. A screen that moves deletes its part, and the last one deletes the file.
- Finished examples: `features/reports` (queries, paged table, export), `features/statusbar`
  (stream), `features/code` (commands with optimistic patches).

## 1. Check the plan for the store

Find the store's row in L30 §5.9 (class UI / Device / Core / Mixed, what it becomes, milestone)
and its procedures in §5.3. Confirm the procedures exist in `src/contracts/rpc/index.ts` and
`src/contracts/meta.ts`; if not, do `add-rpc-endpoint` first (contracts are coordinator-owned).

## 2. Split the store

- **UI state** (open drawer, selected tab, editor target, draft text) stays in Zustand.
- **Core data** leaves the store: it is read with a query hook and written with a command.
- A command returns `{ value, changeSeq }` and the data layer writes `value` back. Use an optimistic
  patch only where L30 §5.4 allows it. An error rolls back and shows a toast with the translated
  `error.messageRef`, except `rpc.invalid_input` and `<module>.invalid`, which go back to the form
  (§5.4 rule 5). Entities with `rev` send `expectedRev`; `db.conflict` shows "Changed elsewhere".
- Ids, time and random values come from the Core, not `Date.now()` or counters in the store.

## 3. Answer the procedure in the mock Core

Add the handler in `services/mock-core/handlers/` (or the folder of its area), list its path in
`implemented.ts`, and keep the fixtures in `src/mocks/`. The mock follows the rules of the L-doc:
the suites of `test/contract/` run against the mock and the real Core. Add one for what the screen
depends on, and correct the mock when they differ.

## 4. UI

- Each status of a query needs a visible treatment: `loading` (skeleton), `error` (with Retry),
  `unavailable` (`ComingSoon`) and an empty answer.
- The desktop never shows mock data (AGENTS.md rule 12): no fixture and no made-up number. An unknown
  value reads "Unknown" or "—".
- Import contract **types only** (`import type … from '@koda/contracts/…'`, or `@/services`); the
  bundle carries no Zod (§5.11).
- New strings go in both `en.json` and `pt-BR.json` of the feature's i18n folder; tokens and
  primitives only; a11y per `CONTRIBUTING.md`.

## 5. Tests (Vitest `web` project, jsdom)

- Mount the screen over `createHarness()` of `services/data/test-harness.ts`, which puts the mock
  Core behind a loopback transport. `wrapClient` changes one answer, `delayReplies` makes it slow and
  `withoutCapabilities` takes a procedure away. `features/reports/reports-test-kit.tsx` is an example.
- Cover loading, ready, empty, error with Retry, unavailable, and the roll-back of a failed command.
- `use-resource.ratchet.json` counts the old `useResource(` calls: lower it when you remove one.

## 6. Finish

`pnpm check`, `pnpm test:contract` and `pnpm e2e`. If the result differs from the store's L30 §5.9
row, update L30 in the same change and say why (AGENTS.md rule 1).
