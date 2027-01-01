# ADR 0001 — Foundations

Date: 2026-12-10 · Status: accepted

## Decisions

1. **Electron** as the desktop shell. The agent SDKs, `node-pty` and git tooling the next phase
   needs are Node-native; Tauri would mean Rust plus Node sidecars. Cost: larger binary.
2. **The renderer is also a web app.** `vite.web.config.ts` serves it without Electron so UI work,
   e2e and screenshots need no desktop runtime.
3. **CSS-variable tokens exposed through Tailwind v4 `@theme`.** Tailwind's default palette, type
   scale and radii are reset, so off-system values fail to compile into a class instead of slipping in.
4. **Feature slices with lint-enforced boundaries.** Parallel contributors work in
   disjoint folders; cross-feature use goes through a public `index.ts`.
5. **`services/` as the seam.** UI is built against an async interface served by mocks, so the logic
   phase replaces one module instead of rewriting screens.
6. **Original, procedural mascots.** Agents are drawn from a small spec (`shape`, `hue`, `eyes`,
   `seed`) by our own SVG renderer — no third-party avatar package or artwork.
7. **i18n from day one** (English default, Brazilian Portuguese complete), one namespace per feature,
   with a test that keeps locale files in sync.
8. **TypeScript 6**, because `typescript-eslint` does not yet support TypeScript 7.
