# Koda — guide for AI coding agents

Koda is an open source desktop app (Electron, macOS + Windows) for working with a team of AI agents.
A headless **Core** process owns all data and work, and the UI reaches it through a typed contract.
Both are complete for a first release. What is left needs real accounts, machines and signing keys:
`docs/plan/m11-work-breakdown.md` §6 and `docs/testing/manual-checklist.md`.

Read before changing anything:

| You are touching             | Read                                                            |
| ---------------------------- | --------------------------------------------------------------- |
| anything                     | this file, then `docs/spec/logic/L00-overview.md`               |
| a logic area                 | its `docs/spec/logic/Lxx-*.md` (index in L00 §7)                |
| a screen                     | `docs/spec/NN-*.md`, `docs/design-system.md`, `CONTRIBUTING.md` |
| architecture or a dependency | `docs/architecture.md`, `docs/adr/`                             |
| packages, updates, a release | `docs/release.md`, `docs/spec/logic/L29-packaging-release.md`   |

## Commands

```bash
pnpm install
pnpm check         # typecheck + lint + unit tests — must pass before you say work is done
                   # (`pnpm check:static` is its first half, without the tests)
pnpm test          # unit tests only (Vitest: `web` project in jsdom, `node` project for Core, contracts, lint rules)
pnpm test:contract # contract suites in test/contract/**/*.contract.ts against the mock Core (Vitest `contract`)
pnpm test:contract:real # build + build:web, then the same suites against the mock AND a real headless
                   # Core over dev attach, plus the bundle checks (Vitest `contract-real`; CI `contract` job)
                   # (builds with `--mode test`, which turns on __KODA_TEST_HOOKS__)
pnpm test:ssh      # hosts against OpenSSH in a container (needs Docker; skipped without it, CI job `ssh`);
                   # `pnpm test:ssh:windows` runs only on the hosted runner of the CI job `ssh-windows`
pnpm test:smoke    # opt-in calls to real vendors with real keys (L28 §5.8); never in CI or `pnpm check`
pnpm catalogue:update # refresh the committed models.dev snapshot in resources/ (by hand, then commit)
pnpm contract:top-commands # renderer call-site counts behind test/contract/behaviour.list.json
                   # (`--write` updates the list, `--check` fails when it is stale)
pnpm build:relay   # pack the relay of L24 §5.8 into release/ (`-- --shell DIR` names the phone's app)
pnpm test:relay    # tests of the relay, packed and in front of a composed Core
pnpm e2e           # Playwright against the web build (mock transport)
pnpm build:pwa     # the app of the phone in out/pwa, for the Core and the relay (L30 §5.12, ADR 0196)
pnpm e2e:pwa       # that app under Playwright's phone profile: real headless Core, packed relay, test CA
pnpm e2e:electron  # Electron smoke test: real Core, port handover, reload, Core restart
                   # (Linux: `xvfb-run -a pnpm e2e:electron`; the app runs with --no-sandbox)
pnpm dev:web       # UI in the browser on mock data (`?seed=empty`, `?live=off`, `?latency=`, `?fail=`)
pnpm dev:core      # headless Core serving dev attach on 127.0.0.1:7317, data in .koda-dev-data/;
                   # with dev:web running, open http://localhost:5173/?core=attach to use it
pnpm dev           # full Electron app with the real Core
pnpm package       # installers of this system in release/ (L29 §5.1). It needs the helpers of `pnpm helpers`;
                   # KODA_PACKAGE_WITHOUT=all packs without the ones that are missing
pnpm package:smoke # judges that package and starts it with --smoke (Linux: xvfb-run -a; --no-sandbox as root)
pnpm audit:prod    # high and critical advisories in production dependencies (CI runs it on `main` and
                   # when a pull request touches a package)
pnpm core:info     # build, then run the headless Core once (prints system.info; --data-dir D)
pnpm helpers       # C helpers for hosts into out/helpers (`-- linux-x64 win32-x64 --sanitize --test`)
pnpm bundle:host   # Core bundle for a Linux host into out/host (needs Docker and `pnpm build`)
pnpm format        # Prettier
```

`pnpm typecheck` covers three configs: `tsconfig.node.json` (main, preload, e2e, configs),
`tsconfig.web.json` (renderer) and `tsconfig.core.json` (Core and contracts, with
`exactOptionalPropertyTypes`). It runs the native compiler, `typescript-native` (ADR 0195);
`pnpm typecheck core` checks one of them. The Electron binary downloads on first use; to fetch it up front run
`node node_modules/electron/install.js`. Core and contract tests run behind an egress guard
(`test/setup/egress-guard.ts`): any socket to a non-loopback address fails. Use `test/fake-model`
and `test/fake-provider-http` instead of a vendor. Set `KODA_DATA_DIR` to point an unpackaged app or the
headless Core at a throwaway data directory.

## Map

```
src/contracts/     types, Zod schemas, RPC contract, error and event catalogues. Imports nothing.
src/core/<module>/ the Core: plain Node ESM. Never imports `electron` or anything from the renderer.
src/main/          Electron supervisor: windows, tray, OS bridges. No business logic.
src/preload/       hands the Core's MessagePort to the renderer.
src/renderer/src/  the UI (see CONTRIBUTING.md for its layers).
docs/spec/logic/   the logic spec. Code and spec must agree; change both in the same commit.
```

## Rules

1. **Spec first.** Behaviour comes from the L-docs. If the code needs to differ, update the document
   in the same change and say why. Structural decisions get an ADR in `docs/adr/`.
2. **Contracts are frozen during parallel work.** `src/contracts`, `package.json`, the lockfile,
   lint/TS configs and the API router belong to the coordinator. Need a change? Ask; do not edit.
3. **Module shape (Core).** `index.ts` is the only public surface; `ports.ts` declares the interfaces
   the module needs and offers; implementations of other modules are never imported — they are
   injected in `core/api/compose.ts`. One responsibility per file, under ~250 lines.
4. **Determinism.** Time comes from `kernel/clock`, IDs from `kernel/ids`, randomness from an injected
   source. No `Date.now()`, `Math.random()` or `setTimeout` in logic code.
5. **Every boundary validates.** RPC inputs, tool inputs, files, webhook bodies and anything from a
   model or an external process are parsed with Zod before use.
6. **Secrets never leave the Core.** Never log them, never put them in events, errors or RPC
   results. Use `secret://` references. Child processes get an allow-listed environment.
7. **No user-facing prose in the Core.** Emit message keys with params (L00 §4.5); add the strings to
   the renderer's `en.json` and `pt-BR.json`.
8. **Errors are `KodaError`** with a catalogued code. No bare `throw new Error` across a boundary.
9. **Tests ship with the code**, next to it as `*.test.ts`. Core tests run in Node with a temp
   database and the fake clock; model calls use the deterministic fake model. Test behaviour and
   state machines, not implementation details. A bug fix starts with a failing test.
10. **TypeScript strict**, no `any`, no non-null assertions on external data, named exports only.
11. **UI rules** (tokens only, i18n in both languages, primitives, a11y) are in `CONTRIBUTING.md`.
12. **Honest numbers.** Never invent, hard-code or mock a value shown to the user in the desktop
    build. Unknown is a valid value.

## Definition of done

- The acceptance criteria of the L-doc section you implemented each have a passing test.
- `pnpm check` passes; `pnpm e2e` passes when you touched the renderer.
- No new lint suppression without a comment giving the reason.
- Docs updated; commit message says what changed and why.

## CI

A pull request runs the jobs that its files can break (`scripts/ci/changes.ts`, L29 §5.7), and `main` runs
them all. The job `ci` is the one required check. A new job in `ci.yml` goes into the `needs` of `ci`, names
its `permissions` and a `timeout-minutes`, and takes actions by their commit: `test/lint/ci-workflow.test.ts`
checks this. A suite runs in one job only.

## Git

Small commits, one module or concern each, imperative subject (`core/db: add migration runner`).
Never commit secrets, databases, or build output.
