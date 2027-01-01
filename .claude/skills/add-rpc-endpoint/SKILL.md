---
name: add-rpc-endpoint
description: Add an RPC procedure (query, command or stream) end to end - contract in src/contracts/rpc, metadata, router handler in core/api, typed client, tests. Use when an L-doc §3 lists a procedure the Core does not serve yet.
---

# Add an RPC endpoint

The contract is oRPC, contract-first (L00 §4.3, L01 §3). `src/contracts/` is
**coordinator-owned**: during parallel work, write the exact contract change you need in your
report instead of editing it. When you are the coordinator (or were told to), follow all steps.

## 1. Read the spec row

The owning L-doc §3 gives name (`<module>.<verb><Noun>`), kind, input, output, principal access and
errors. L01 §3.2 lists the metadata every procedure declares. L01 §5.9 defines access checks.

## 2. Contract (`src/contracts/rpc/<module>.ts`)

Copy the style of `src/contracts/rpc/system.ts` and `feed.ts`:

```ts
import { oc } from '@orpc/contract';
import * as z from 'zod';

export const ThingSchema = z.object({ id: z.string(), name: z.string() });
export const get = oc.input(z.strictObject({ id: z.string() })).output(ThingSchema);
// stream: .output(eventIterator(FrameSchema))
// command: output z.object({ value: ThingSchema, changeSeq: z.number().int().min(0) })
```

- Inputs are `z.strictObject` with bounds (`max`, `int`, `min`): the parse is the boundary check.
- Register it in `contract` in `src/contracts/rpc/index.ts` and export the inferred types
  (`export type Thing = z.infer<typeof thing.ThingSchema>`). Contracts import only `zod`,
  `@orpc/contract` and their own files (lint rule).
- Add an entry to `meta` in `src/contracts/meta.ts`: `{ kind, access, since }` (+ `sensitive` when
  input/output must never be logged). `src/contracts/rpc/contract.test.ts` fails if `meta` and the
  contract disagree. `capabilities()` derives `hello.capabilities` from `meta`.
- New error codes: add them to `ERROR_CATALOGUE` in `src/contracts/errors.ts` with the
  retryability the L-doc's error table gives, and their strings to the renderer's `en.json` and
  `pt-BR.json` (`src/renderer/src/shared/i18n/locales/`).
- An incompatible change before 1.0 bumps the minor of `CONTRACT_VERSION`
  (`src/contracts/version.ts`).

## 3. Router (`src/core/api/router.ts`)

```ts
thing: {
  get: os.thing.get.handler(({ input, context }) => deps.things.get(input.id, context.principal)),
},
```

- Handlers stay thin: they call a module port held in `RouterDeps`, built in
  `src/core/api/compose.ts` (see the `add-core-module` skill).
- The principal comes from `context.principal` (the channel), never from input.
- Throw `KodaError` (from `../kernel`). The interceptor (`src/core/api/interceptor.ts`) checks
  `meta[path].access` against the principal before the handler runs, maps oRPC validation failures
  to `rpc.invalid_input` (paths only, no values), wraps anything else as `core.internal`, and logs
  one line per call. Add an HTTP-like status to `STATUS` there only for new transport-level codes.
- Streams return an async generator that honours `signal` (see `watchChanges` in
  `src/core/api/feed-stream.ts`).
- Commands write through `db.write` and append change-feed rows in the same transaction, then
  return `{ value, changeSeq }`.

## 4. Clients

No client code to write: `KodaClient` (`ContractRouterClient<KodaContract>`) is inferred from the
contract. The in-process client (`createInProcessClient`, `src/core/api/client.ts`) and the
renderer's `coreClient()` (`src/renderer/src/services/transport/index.ts`) pick it up. The
renderer imports contract **types only** (no Zod in its bundle, L30 §5.11). Wiring the UI is the
`wire-feature-store` skill.

## 5. Tests (`src/core/api/router.test.ts` or the module's own test)

```ts
const t = openTestCore();                    // src/core/api/testing.ts
const client = createInProcessClient(t.core);
await expect(client.thing.get({ id })).resolves.toEqual(…);
```

Cover: the happy path; invalid input → `rpc.invalid_input` without the value in the error
(`toKodaError(e).toJSON()`); access → a `device:dev_…` principal gets `rpc.forbidden` on
`local-only`; each catalogued error of the row; for commands, the `changeSeq` and the feed item
(`client.feed.changes({ after })`); for streams, resume from a cursor and `return()` closes it.

## 6. Finish

`pnpm check`. If the renderer uses it, `pnpm e2e` too.
