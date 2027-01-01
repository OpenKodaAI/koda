# M2 implementation team: shared brief

Every implementer of an M2 package reads this first, then `AGENTS.md`,
`docs/spec/logic/L00-overview.md`, `docs/spec/logic/RECONCILIATION.md` (R98, and R99 to R102 for
M2), `docs/spec/logic/L04-providers-and-models.md` and its own package section in
`docs/plan/m2-work-breakdown.md` §3. The package section lists the goal, the owned directories, the
ports and the acceptance criteria (ACs) in scope. §4 of the breakdown (security) binds every
package; §6 records the decisions already taken, so do not reopen them.

## State you start from

- Contract **0.3.0** is **frozen**. `src/contracts/**` holds every M2 entity (`entities/model.ts`,
  `price.ts`, `provider.ts`, `usage.ts`), the zod-free brand table `providers/brands.ts`, the 27
  `providers.*` procedures with their metadata (`rpc/providers.ts`, `providers-meta.ts`,
  `providers-access.ts` for the per-input `accessFor` of `setDefault`), and the M2 error codes,
  events, topics and settings keys.
- Three M2 migrations are in `src/core/db/migrations/`: `20261218000000_providers_init`
  (connections, credentials, models, catalogue snapshots, overrides, price rules, plan periods,
  usage windows), `20261218000100_model_defaults` (the one-row `model_defaults` table, seeded) and
  `20261218000200_usage_init` (the usage ledger with generated cost columns, hourly and cumulative
  rollups). Their tests are `m2-schema.test.ts` and `m2-constraints.test.ts`.
- `src/core/api/routes/{catalogue,providers,model-policy}.ts` hold one handler per procedure, each
  `notImplemented(path)` (answers `rpc.not_found`, absent from `system.capabilities`) until a
  facade is passed. Each file declares the facade interface its module must offer.
  `compose.ts` has an M2 block naming the construction order (steps 1 to 8 after `bootStorage`)
  and passes `undefined` facades; the `providers.setDefault` access loader fails closed until
  package C replaces it.
- Kernel: `kernel/domain-bus.ts` (typed bus events, payloads validated on emit) is on the Kernel as
  `domainBus`; `Clock.zone()` gives the IANA time zone (`FakeClock(start, zone)` and `setZone`).
- Build constant `__KODA_TEST_HOOKS__` is `true` only in `electron-vite build --mode test`
  (`test:contract:real`, `e2e:electron`) and in Vitest; never in a release build.
- Renderer: `services/procedures.ts` has the 27 entries with topics; the mock Core does **not**
  advertise them (package R adds them at `'0.3'`). Error and effort labels exist in en and pt-BR.
- Nine AI SDK packages are pinned (breakdown §5.4 item 2). Only `src/core/provider-net/**` (and
  `core/host/dev-attach.ts`) may import them, `node:http(s)`, `net`, `tls`, `http2`, `undici` or
  use the global `fetch`; lint enforces it.
- `pnpm check` is green. Keep it green.

## Frozen files

Do **not** edit, even to unblock yourself: `src/contracts/**`, `src/core/db/migrations/**`,
`package.json`, the lockfile, `eslint.config.js`, every `tsconfig*.json`, `vitest.config.ts`,
`vite*.ts`, `electron.vite.config.ts`, `src/core/api/router.ts`, `src/core/api/compose/**`,
`AGENTS.md` and `docs/spec/logic/RECONCILIATION.md`. Need a change there? Finish what you can and
list the exact change and the reason in your report. Do not work around a missing contract field by
widening types or casting.

## Security rules (breakdown §4.1, verbatim)

1. **Keys only in the vault.** A key enters through the Secure Form (`secrets.createForm` +
   `submitRequested`), is claimed by `providers.addCredential` in the same transaction that
   creates the credential, and is read only by `SecretStore.resolve` inside provider-net at send
   time. No module keeps a key in a long-lived object, a cache, a job payload or a closure that
   outlives the request. The renderer never holds it in a store or reducer (L03 §5.4, L30 row 18).
2. **Never in logs, events, errors, RPC results or the ledger.** RPC returns `masked` only.
   `providers.test` returns `{ ok: false, error }` with the catalogued code and params; `detail`
   is the redacted, size-capped provider body and is never rendered raw. Domain events carry ids
   and codes, never URLs with credentials or bodies. A canary test (I2) scans the database, logs,
   events, RPC traffic and the fake server's recorded requests (where the key is expected only in
   the auth header) after the providers contract suite and the onboarding e2e.
3. **Redaction of provider error bodies.** Every body or header text from a vendor passes
   `redactor.redact` before it reaches `KodaError.detail`, a log line or `last_error`
   (`last_error` stores the code only, §2.2). The key just used is primed in the redactor by
   `resolve`, so a body echoing it is caught by layer 1.
4. **Egress allow-list.** provider-net connects only to: the compiled hosts of
   `providers/brands.ts` (each brand's API host and `models.dev`); hosts of user-configured base
   URLs (custom and LAN `local` connections) as stored; `127.0.0.1`/`::1` for discovery. Any other
   host is refused before DNS. Redirects are followed only to the same origin; a cross-origin
   redirect is not followed with the auth header (L04 AC 24) and fails `provider.bad_response`.
   Keys are attached only for the credential's own connection origin
   (`resolve(..., { targetOrigin })`).
5. **SSRF guard for custom base URLs.** L04 §7 exempts user-chosen hosts from the private-address
   rule (L03 §5.11 "Hosts the user explicitly configured"), so a LAN Ollama works. Still always
   applied: scheme `http(s)`; `http` only for loopback, RFC 1918, `.local` and `100.64.0.0/10`
   (`provider.insecure_url` for a public `http` URL with a key); **never** link-local
   (`169.254.0.0/16`, `fe80::/10`), cloud metadata addresses or `0.0.0.0/8`, including through
   IPv4-mapped or NAT64 forms, mirroring L03 §5.11's "never exempt" list; the socket is pinned to
   the checked address (no DNS rebinding between check and connect); no userinfo in the URL. This
   is a spec edit to L04 §7 (§6 Q5).
6. **Local discovery is loopback only.** Probes go to `127.0.0.1:11434` and `127.0.0.1:1234` (and
   `::1`), never to `localhost` names that could resolve elsewhere, never scan a LAN; Koda never
   creates a connection without the user's click (§5.7).
7. **Untrusted catalogue and listings.** models.dev bodies, listing responses and pull progress are
   Zod-parsed with size caps (25 MB catalogue, 2,000 models, bounded numbers); profile text is
   plain text in the UI; a refresh never enables a model (AC 37).
8. **Consent boundaries stay local-only**: `setFallback` (`allowCrossing`), `rotateOnLimit`
   (`updateCredential`), `setDefault` for `fast`/`title`, every credential and connection command.
9. **Child processes**: none in M2. (Ollama pull is HTTP; CLI runtimes are M6.)

Package D's merge needs a security review, the canary scan green and a test per rule 4 to 6.

## Fakes to use

No test reaches a vendor. The `node`, `contract` and `contract-real` Vitest projects run behind
the **egress guard** (`test/setup/egress-guard.ts`): any socket to a non-loopback address fails
with `EGRESS_BLOCKED` and is recorded (`egressAttempts()`); only the opt-in `smoke` project
(`pnpm test:smoke`, real keys, never in CI) runs without it.

- **Fake model**: `test/fake-model` exports `FakeLanguageModel` (extends `MockLanguageModelV4`
  from `ai/test`) driven by the L28 §5.2 script (`text`, `reasoning`, `toolCall`, `usage`,
  `finish`, `when.lastUserIncludes` / `system`; strict mode throws `FakeModelError`; `calls`
  records every call). Use it for the one-token test, effort mapping and usage capture.
- **Fake provider HTTP server**: `test/fake-provider-http` exports
  `startFakeProviderServer(routes)` on `127.0.0.1` with default routes for every brand's
  model-list shape, Ollama, LM Studio, OpenRouter `/api/v1/key` and models.dev `api.json`;
  `script(method, path, ...replies)` queues statuses (200, 401, 402, 429 with `retry-after`,
  503, redirect, `hang`); `requests` records every request. Package D owns both fakes after the
  freeze and grows them; others ask D (or list the need in the report).
- **Core**: `migratedTestDb` (`src/core/db/testing.ts`), `openTestCore` and friends
  (`src/core/api/testing.ts`), `testKernel` and `FakeClock` (`src/core/kernel/testing.ts`,
  `clock.ts`), `testKeyWrapper` for the vault. The real Core reads `KODA_TEST_PROVIDER_BASE`
  (L28 §5.3) only when `__KODA_TEST_HOOKS__` is true; package D wires that.

Only `*.test.ts` files may import `test/fake-model`, `test/fake-provider-http` and the `testing.ts`
helpers (lint rule).

## Rules of the team

1. You work in your own git worktree. Run `pnpm install --offline` first (fall back to
   `pnpm install`). Commit there in small commits, one concern each; do not push, do not merge,
   do not touch other branches.
2. **Commit trailer.** End every commit message with exactly the two trailer lines your task
   prompt gives you (`Co-Authored-By: …` and `Claude-Session: …`), and name no model anywhere
   else in the message.
3. Edit only the directories your package owns, plus your `src/core/api/routes/<module>.ts`
   (replace stubs with facade calls, grow the facade there) and one clearly delimited block in
   `src/core/api/compose.ts` at your step of the M2 block (call a `create<Module>(deps)` factory
   from your `index.ts`). The coordinator resolves conflicts in that file.
4. Other modules are reached through ports you declare in your `ports.ts`, with a fake in your
   tests. Never import another module's implementation. Domain events go through
   `kernel.domainBus`.
5. Spec first. Behaviour comes from the L-doc. Where the L-doc is silent or wrong for M2, make the
   narrowest choice, edit the L-doc section in the same commit, and list it in your report.
   `m2-verify` markers (breakdown §5.4) are checked against the vendor's documentation or the
   installed package, with the evidence in `docs/testing/verify-log.md`. Nothing a later
   milestone owns is built early.
6. Core code: time from `kernel/clock`, ids from `kernel/ids`, no `Date.now()`, `Math.random()` or
   `setTimeout` in logic; Zod at every boundary (every vendor body, listing, catalogue and stream
   frame); `KodaError` with a catalogued code; message keys, never prose; secrets never in logs,
   events, errors or RPC results; files under about 250 lines; named exports; no `any`.
7. Every AC in scope gets a test whose name starts with the AC id, e.g. `it('L04 AC 9: …')`. An AC
   you cannot cover is listed in the report with the reason.
8. New user-facing strings: Core packages do not edit renderer locale files. List each key with its
   English and pt-BR text in the report.
9. **Contract suites.** The harness exists now (`test/contract/transport.ts`, `LEGS`, the
   validating client), so each Core package that serves procedures writes its own suite file:
   A `test/contract/catalogue.contract.ts`, B `test/contract/providers.contract.ts`, C
   `test/contract/model-policy.contract.ts`, with shape cases for its procedures on both legs.
   Until R's mock handlers land, guard the mock leg with `MOCK_IMPLEMENTED` (`services/mock-core/implemented.ts`) rather than
   skipping the file. R makes the mock pass every suite, owns `behaviour.list.json` additions and
   the canary scan (`test/contract/providers-canary.contract.ts`).
10. Before reporting: `pnpm check`, `pnpm format:check` and `pnpm test:contract` pass in your
    worktree; package D also runs `pnpm test:contract:real`, package R also `pnpm e2e`.

## Report

The report is your **final message** to the coordinator. Do not write it to a file (no
`REPORT.md`). It lists:

- branch name and the list of commits;
- ACs covered, by id, and ACs not covered with the reason;
- facade and ports you offer, ports you consume through fakes;
- changes you need in frozen files, each with the reason;
- spec edits you made, and `m2-verify` markers you settled with their evidence;
- strings to add (key, en, pt-BR);
- the last lines of `pnpm check` and `pnpm test:contract`.
