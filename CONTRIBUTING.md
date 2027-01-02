# Contributing to Koda

Open source desktop app (Electron, for macOS, Windows and Linux) for working with a team of AI agents.
The headless Core (`src/core`) owns all data and work, and the screens reach it through a typed contract
(`src/contracts`). In the browser the same screens run on a mock of the Core. Read `AGENTS.md` and
`docs/spec/logic/L00-overview.md` before touching the Core.

## Commands

```bash
pnpm dev:web       # renderer in the browser at http://localhost:5173 (fastest loop)
pnpm dev           # full Electron app
pnpm check         # typecheck + lint + unit tests — run before saying work is done
pnpm e2e           # Playwright smoke tests against the web build
pnpm e2e:electron  # Electron smoke test with the real Core (Linux: xvfb-run -a pnpm e2e:electron)
pnpm screenshots   # writes PNGs of every route to e2e/__screenshots__/ for visual review
node scripts/docs-pictures.mjs   # with `pnpm dev:web --port 5199` running: writes docs/screenshots and docs/media for the README
pnpm format        # Prettier
```

Useful URLs: `/#/_ds` is the design system gallery. Startup overrides for testing:
`/?theme=light&lang=pt-BR&platform=win#/tasks`.

## Pull requests

1. Open it against `main`. A draft is enough to start the checks. A branch alone starts none.
2. Before that, run `pnpm check`, and `pnpm e2e` when a screen changed. The rest runs on GitHub, because it
   needs three systems: you do not need a Mac to send a change.
3. CI runs only what your files can break. A document takes a few minutes, a change of the Core about half an
   hour. The check `ci` at the end is the one that counts.
4. Something failed? The job has the same command in its log as you have here (`pnpm check:static`,
   `pnpm test`, `pnpm test:contract:real`, `pnpm e2e`…). A test that fails only now and then is a bug of its
   own. Say so in the pull request, and do not skip it.
5. A new package needs a reason in the description. A high or critical advisory in what Koda ships stops
   the change (`pnpm audit:prod`).

A security hole does not belong in a pull request or an issue. See `SECURITY.md`.

## Where things live (`src/renderer/src`)

| Folder             | Holds                                                                             | May import                                       |
| ------------------ | --------------------------------------------------------------------------------- | ------------------------------------------------ |
| `app/`             | shell, router, feature registry                                                   | everything below                                 |
| `features/<name>/` | one product area: `components/`, `i18n/`, `routes.tsx`, `manifest.ts`, `index.ts` | other features' `index.ts`, and everything below |
| `design-system/`   | tokens, primitives, mascots, charts, motion                                       | `shared`, `domain`                               |
| `services/`        | the data API (queries, commands, streams) and the mock Core                       | `mocks`, `domain`                                |
| `mocks/`           | typed fixtures                                                                    | `domain`                                         |
| `shared/`          | i18n, layout stores, preferences, hooks, `cn`, formatters                         | `domain`                                         |
| `domain/`          | pure TypeScript types                                                             | nothing                                          |

ESLint enforces this table. `src/main` and `src/preload` are the Electron side and stay tiny.

Outside the renderer: `src/contracts` (types, Zod schemas, the oRPC contract), `src/core`
(`kernel`, `db`, `api`, `host`; plain Node, tested by Vitest's `node` project), `src/main` and
`src/preload`. The renderer may import contract **types** and the zod-free files
(`errors`, `meta`, `version`, `desktop-ipc`) only. See `docs/architecture.md`.

## Rules

1. **Tokens only.** No hex colors, no `px` font sizes, no Tailwind palette colors (`bg-zinc-900` does not exist here). Use `bg-control`, `text-fg-muted`, `rounded-2xl`, `text-sm`… What a page says has no box and no line around it. See `docs/design-system.md`.
2. **No hard-coded UI text.** Every string goes in the feature's `i18n/en.json` **and** `i18n/pt-BR.json` (same keys — a test checks). The manifest names the English file only; `app/portuguese.ts` finds the other one by its folder. Read with `useTranslation('<feature id>')`; shared words live in the `common` namespace (`t('common:actions.save')`).
3. **Data comes from `@/services`.** Features never import `@/mocks`. Read with `useQuery` or `usePagedQuery`, render a skeleton while nothing has arrived, and write with `useCommand` or `runCommand`.
4. **Reuse primitives.** Before writing a button, menu, dialog, badge or input, look in `design-system/primitives`. If something is missing and generic, add it there (with a gallery entry); don't build a one-off in a feature.
5. **Every routed page calls `usePageTab({ title, icon })`** and gives contextual side content through `<RightPanelContent>`.
6. **Motion** uses the presets in `design-system/motion`, and the springs and durations from tokens. Nothing may wait for an animation, and only ambient loops go on. Honour `useReducedMotion()`.
7. **Accessibility.** Real `<button>`s, labels on icon buttons (`aria-label`), visible focus, keyboard reachable, WCAG AA contrast in both themes.
8. Format numbers, tokens and money with `shared/lib/format.ts`, and every date or time with `useDates()`.
9. Components: one per file, PascalCase file name, named export, props interface above it, under ~200 lines — split when larger. No default exports. No `any`.
10. Tests sit next to the code as `*.test.ts(x)`. Test behaviour that can break (state, formatting, generators), not markup.

## Adding things

- **Feature:** create `features/<name>/` with a `FeatureManifest` in `manifest.ts`, export it from `index.ts`, then add it to `app/registry.ts`. Write each route with `lazyPage` and each dialog that the shell shows with `lazyPart` (`parts.ts`), so their code is not in what a window loads first (L27 B19). `index.ts` holds only re-exports. Routes, translations and ⌘K commands all flow from the manifest.
- **Primitive:** add to `design-system/primitives/<Name>.tsx`, export from `primitives/index.ts`, add a section in `features/gallery/sections/`.
- **Data:** read a Core procedure with `useQuery`, `usePagedQuery` or `readQuery` from `@/services` and write with `runCommand` (L30). For the web demo, answer the procedure in `services/mock-core/handlers/`, list it in `services/mock-core/implemented.ts`, and keep fixtures in `mocks/`.

## Docs

`docs/spec/` (what each screen is and does) · `docs/spec/logic/` (how the Core works) · `docs/release.md` · `docs/design-system.md` · `docs/architecture.md` · `docs/adr/`.
