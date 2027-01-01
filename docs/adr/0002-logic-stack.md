# ADR 0002 — Stack of the logic layer

Date: 2026-12-10 · Status: accepted

Evidence: `docs/research/2026-12-tech-stack.md`, spikes `docs/research/spikes/S1-sqlite.md` and
`S2-electron-ipc-ai-pty.md` (every claim below was run on Node 22 and inside an Electron 45
`utilityProcess`).

## Decisions

1. **A headless Core in an Electron `utilityProcess`.** All state and work live there; main only
   supervises and brokers ports. The same code runs under plain Node (tests, `koda-core`).
   Renderer reloads and Core restarts were both recovered in the spike (restart ≈ 100–150 ms).
2. **oRPC, contract-first**, over `MessageChannelMain` ports (desktop) and WebSocket (remote,
   headless), Zod 4 schemas in `src/contracts`. Measured ≈ 0.2 ms round trip, ≈ 50k stream events/s.
   The renderer always calls through a `DynamicLink` that swaps ports, because a call on a closed
   port never settles. Streams take a cursor; resume is done by the application.
   _Fallback:_ a hand-rolled `[id, kind, payload]` protocol on the same ports.
3. **SQLite through `better-sqlite3` 13 + Drizzle ORM 0.45**, WAL, one writer (the Core thread),
   read-only connections in worker threads. It is an N-API addon with prebuilds: the same binary
   loads in Node 22 and Electron 45, so there is no dual-ABI build. FTS5 and `sqlite-vec` 0.1.9
   passed in both. Native files go in `asarUnpack`.
   _Fallback:_ built-in `node:sqlite` (needs Drizzle 1.0 RC; still experimental on Node 22).
4. **Vercel AI SDK 7** for API-key and local providers, pinned to the major. We use only the v7
   names (`instructions`, `result.stream`, `isStepCount`, `usage`) and compute cost ourselves.
   Tests use `MockLanguageModelV4` from `ai/test`.
   Installed at the M2 freeze (2026-12-11, exact pins, versions checked with `pnpm view`): `ai`
   7.1.4, `@ai-sdk/anthropic` 4.0.119, `@ai-sdk/openai` 4.0.133, `@ai-sdk/google` 4.0.138,
   `@ai-sdk/xai` 5.0.61, `@ai-sdk/mistral` 4.0.98, `@ai-sdk/deepseek` 3.0.97,
   `@ai-sdk/openai-compatible` 3.0.104 (custom endpoints, LM Studio, provisionally Ollama) and
   `@openrouter/ai-sdk-provider` 3.1.0 (provider-reported cost). Only `src/core/provider-net/`
   may import them (lint rule). See `docs/plan/m2-work-breakdown.md` §5.4 item 2.
5. **Model catalogue from models.dev**: a bundled snapshot, refreshed in the background, with
   local overrides.
6. **External agent CLIs through ACP and vendor entry points** (see ADR 0003), never by handling
   their credentials.
7. **MCP with the official v2 TypeScript client**, driven directly so OAuth and Apps stay ours.
8. **Secrets:** one random data key, wrapped by `safeStorage` (async API only) on the desktop or by
   a passphrase KDF when headless; AEAD per secret. `basic_text` (Linux without a keyring) is not
   protection: the app says so and asks before storing.
9. **Terminals:** `@lydell/node-pty` (prebuilt, N-API, no toolchain in CI).
10. **Renderer served from `app://`** with the CSP sent as a response header.
11. **Scheduling:** `croner` plus our own durable queue in SQLite. ADR 0188 replaces `croner` with
    our own parser.
12. **TypeScript stays on 6** until `typescript-eslint` supports 7.

## Consequences

- Main, preload and Core are ESM (sandboxed preloads stay CommonJS output).
- A utility process does not exit when its event loop drains: shutdown is explicit.
- Linux CI always runs with unprotected secret storage; vault tests use an injected key wrapper.
