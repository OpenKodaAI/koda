# Koda logic layer: technology research (verified 2026-12-10)

Versions come from the npm registry today; policy claims come from vendor pages fetched today. Items I could not verify are flagged inline and collected at the end.

Two context facts: Electron 45.7.0 embeds Node 24.22 and Chromium 156, and TypeScript `latest` is now 7.0.2.

## 1. Provider-agnostic LLM layer

- **Vercel AI SDK:** `ai` 7.1.4 (Apache-2.0). It is ESM-only and needs Node 22+.
- **Provider packages:**

| Provider           | Package                                   | Version       |
| ------------------ | ----------------------------------------- | ------------- |
| Anthropic          | `@ai-sdk/anthropic`                       | 4.0.119       |
| OpenAI             | `@ai-sdk/openai`                          | 4.0.133       |
| Google             | `@ai-sdk/google`                          | 4.0.138       |
| xAI                | `@ai-sdk/xai`                             | 5.0.61        |
| Mistral            | `@ai-sdk/mistral`                         | 4.0.98        |
| Groq               | `@ai-sdk/groq`                            | 4.0.94        |
| OpenAI-compatible  | `@ai-sdk/openai-compatible`               | 3.0.104       |
| OpenRouter         | `@openrouter/ai-sdk-provider`             | 3.1.0         |
| Ollama (community) | `ai-sdk-ollama` / `ollama-ai-provider-v2` | 4.7.0 / 4.1.0 |

- **v7 renames:** `system` is now `instructions`, `fullStream` is `stream`, `onFinish` is `onEnd`, and `createGoogleGenerativeAI` is `createGoogle`. `xai()` now defaults to the Responses API.
- **Reasoning:** a top-level `reasoning` option takes `'provider-default' | 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'`. It maps to each provider's native setting and rounds down with a warning. `providerOptions` silently overrides it; use that for exact budgets, OpenAI `reasoningSummary` or Google `includeThoughts`.
- **Usage:** `usage` totals all steps. Cache and reasoning tokens are in `inputTokenDetails.cacheReadTokens`, `cacheWriteTokens` and `outputTokenDetails.reasoningTokens`. There is no built-in cost calculation.
- **Tools and MCP:** approval is via `toolApproval: { tool: 'user-approval' }`. The MCP client is `@ai-sdk/mcp` 2.0.114 (`createMCPClient`), with MCP Apps support.
- **Harness adapters:** experimental `@ai-sdk/harness`, `-claude-code`, `-codex`, `-grok-build` and `-acp` (1.0.x) drive vendor CLIs through one `HarnessAgent` API.
- **Alternatives:** pi-ai moved to `@earendil-works/pi-ai` 1.9.1 (MIT); the old `@mariozechner/pi-ai` is stale. `@tanstack/ai` is 1.13.1 (MIT). LiteLLM is a Python proxy and a poor fit to embed.
- **Catalogue:** `https://models.dev/api.json` is live with 329 providers and about 10,000 models. Each entry has cost, cache pricing, limits, modalities and `reasoning_options`.
- **Not verified:** Anthropic `cacheControl` prompt-caching syntax in v7 (from memory, still via `providerOptions.anthropic`).

**Recommendation:** use AI SDK 7 in a utility process. Bundle a models.dev snapshot, refresh it in the background, and compute cost yourself.

## 2. Subscription auth

- **(a) Claude:** Anthropic's legal page says developers, including Agent SDK users, should use API keys. It does not permit third parties to offer Claude.ai login, to route requests through Free/Pro/Max/Ultra credentials, or to collect, store or intermediate those tokens. An end user may sign in to the unmodified Claude Code binary with their own subscription, including where a platform hosts it. So: spawn the user's official `claude` (2.1.341), let it own login, and never touch its tokens. Using `@anthropic-ai/claude-agent-sdk` (0.3.341) with subscription credentials inside your product is not sanctioned.
- **(b) ChatGPT:** this is the most permissive. "Sign in with ChatGPT" has a documented path for open-source and locally hosted apps. You request a client ID, run PKCE with a stable host ID, then either call the Responses API directly or spawn `codex app-server` with the token in `ACCESS_TOKEN`.
  - Preview limits: `store:false` and `stream:true` are required; `previous_response_id`, hosted tools, native computer use and `max_output_tokens` are unavailable; your app refreshes tokens.
  - Paid or remotely hosted apps need the interest form. Terms dated 2026-09-29 prohibit pooling usage.
  - Packages: `@openai/codex` and `@openai/codex-sdk`, both 0.176.0 (Apache-2.0).
- **(c) Gemini:** prohibited. The Gemini CLI terms call third-party access to its backing services via its OAuth a violation with suspension risk. For unpaid-tier and Google One users, Gemini CLI was replaced by Antigravity CLI on 2026-06-18. Forum staff say wrapping Antigravity CLI with a consumer login also violates its terms (indicative, not authoritative). Use API keys only.
- **(d) Copilot:** sanctioned. `@github/copilot-sdk` 1.0.34 (MIT, GA June 2026) supports GitHub OAuth and device flow, billed to each user's Copilot subscription.
- **(e) Grok:** Grok Build CLI speaks ACP, and xAI publishes "Grok OAuth (SuperGrok subscription)" guides for OpenCode and Kilo Code. I found no general third-party policy text, so treat spawning the CLI over ACP as the safe route.
- **ACP:** `@agentclientprotocol/sdk` 2.14.0 (Apache-2.0), with a registry at `cdn.agentclientprotocol.com/registry/v1/...`.
  - Agents with a launch command: Gemini CLI, Copilot CLI, Grok Build, Cursor, OpenCode, Mistral Vibe, Kiro, Junie, OpenHands and others.
  - Via adapter: Claude (`@agentclientprotocol/claude-agent-acp` 0.117.0), Codex (`@agentclientprotocol/codex-acp` 2.13.0), Pi.
- **Not verified:** how Conductor, Opcode, Crystal and Vibe Kanban handle auth today. From memory they spawn the user's installed CLI, and Zed uses ACP.

**Recommendation:** make ACP the single integration for subscription agents, spawning the user's own CLI. Add SIWC for ChatGPT, and API keys via the AI SDK for everything else. Never implement Claude or Gemini OAuth yourself.

## 3. MCP

- **Spec:** current is 2026-07-28 (stateless core, no sessions, versioned extensions). The next revision is targeted for 2027-03-30.
- **SDK:** v2 is split into `@modelcontextprotocol/client`, `/server` and `/core` at 2.5.0 (Apache-2.0), plus `/node` 2.1.2. Schemas use Standard Schema (Zod 4 works). v1 `@modelcontextprotocol/sdk` 1.32.2 gets fixes for at least six months after 2026-07-27.
- **Transports:** stdio and Streamable HTTP.
- **Auth:** OAuth 2.1 with PKCE. Clients must discover via Protected Resource Metadata (RFC 9728), send the `resource` parameter (RFC 8707) and validate `iss` (RFC 9207). Registration is CIMD (SHOULD), pre-registration, or DCR (deprecated, kept for compatibility). stdio servers take credentials from the environment.
- **Desktop flow:** host a static CIMD JSON at an HTTPS URL (GitHub Pages works), use a loopback redirect, open the system browser, and store tokens with safeStorage. The loopback detail is from memory of the client-registration page.
- **Registry:** `GET https://registry.modelcontextprotocol.io/v0.1/servers`, with cursor pagination and `updated_since`.
- **Extensions:** MCP Apps is stable (`@modelcontextprotocol/ext-apps` 2.0.4, MIT). Tasks, Skills and Server Cards are beta. 2026-07-28 removed `notifications/elicitation/complete` and `elicitationId` from URL-mode elicitation.
- **stdio safety:** spawn from a utility process, never the renderer. Use an explicit command and args with no shell, a minimal env allowlist, per-server consent, and pinned package versions. Windows `.cmd` shims need care.

**Recommendation:** use the v2 client directly rather than only `@ai-sdk/mcp`, so you control OAuth and Apps. Implement CIMD first with DCR as fallback.

## 4. Local storage

- **SQLite driver:** `better-sqlite3` 13.2.0 (MIT, Node ≥22) is a native module, so it needs `@electron/rebuild` (4.2.1) or prebuilds, plus `asarUnpack`. `node:sqlite` in Node 24.x is still "1.2 – Release candidate"; it supports `loadExtension` (with `allowExtension: true`) and sessions. `@libsql/client` is 0.18.0 (MIT).
- **ORM:** `drizzle-orm` 0.45.4 and `drizzle-kit` 0.31.11 are stable; 1.0.0-rc.6 exists. Generate SQL migrations at build time and run `migrate()` at startup.
- **Vectors:** `sqlite-vec` is 0.1.9 (2026-03-31, MIT/Apache), with only alphas since. It is brute-force and fine up to roughly 100k chunks. `@lancedb/lancedb` is 0.42.1 (Apache-2.0), with large native binaries. `@sqliteai/sqlite-vector` was reported as Elastic License 2.0, so avoid it.
- **Hybrid search:** FTS5 BM25 plus vector KNN, fused with reciprocal rank fusion.
- **Embeddings:** `@huggingface/transformers` 4.3.2 (Apache-2.0) on `onnxruntime-node` 1.31.1; `fastembed` 3.0.0 (MIT). Run in a utility process and download models on first use.
- **Not verified:** FTS5 availability in Electron's `node:sqlite`, and better-sqlite3 prebuilds for Electron 45.

**Recommendation:** better-sqlite3 + Drizzle 0.45 + sqlite-vec + FTS5, with one writer process and WAL. Default to provider embeddings with an optional local model.

## 5. Secrets

- **safeStorage:** Electron 45 deprecates the synchronous methods, with removal in Electron 46. The async methods use the same key stores and can decrypt old data.
- **Keychain modules:** `keytar` is dead (7.9.0, 2022). `@napi-rs/keyring` is 2.1.2 (MIT).

**Recommendation:** use async safeStorage and store ciphertext in SQLite. Decrypt only in main or utility processes, never expose keys to the renderer, and pass them to child processes via env only.

## 6. Process model

- **Processes:** main is a thin supervisor. A `utilityProcess` per agent host is wired to the renderer by `MessageChannelMain` ports, so runs survive a renderer reload.
- **Typed IPC:** `electron-trpc` shipped 1.0.0 on 2026-10-30 (ESM, Electron ≥35, tRPC ^11.10). oRPC (`@orpc/server` 1.17.3, MIT) has a first-class MessagePort adapter: `RPCHandler` from `@orpc/server/message-port` with `handler.upgrade(port)`.
- **Background mode:** `Tray`, keep running on `window-all-closed`, `powerSaveBlocker.start('prevent-app-suspension')` during runs, and `app.setLoginItemSettings`.
- **Scheduling and queue:** `croner` 11.1.0 (MIT). Use a jobs table with status, lease and heartbeat; persist every agent event append-only and replay on reconnect.

**Recommendation:** oRPC over MessagePort (it also reaches utility processes), plus croner and a self-built SQLite queue.

## 7. Sandboxing, worktrees, PTY

- **Sandbox:** `@anthropic-ai/sandbox-runtime` 0.0.83 (Apache-2.0, ESM, Node ≥22.12) is a beta research preview. macOS uses Seatbelt and Linux uses bubblewrap. Windows is alpha: a dedicated `srt-sandbox` local account, NTFS ACLs and WFP filters, needing a one-time elevated `windows-install`. Claude Code's own docs still recommend WSL2 or a container on Windows.
- **Worktrees:** `git worktree add` per task under an app-managed directory.
- **PTY:** `node-pty` stable is 1.1.0 (2025-12); 1.2.0-beta.19 is current. `@lydell/node-pty` ships prebuilds.
- **Not verified:** node-pty against Electron 45, and Codex's Windows sandbox.

**Recommendation:** sandbox-runtime on macOS; on Windows use approval gating plus optional srt-alpha or WSL. Use node-pty 1.1.0 rebuilt in CI, unpacked from asar.

## 8. Computer use

- **Anthropic:** `computer_toolset_20260801` needs no beta header and is stable for the Claude 5.x models, which reject `computer_20251124` on the Claude API. It has 17 actions including `zoom`, and takes no display-size parameters.
- **OpenAI:** `tools: [{type: "computer"}]` on Responses, returning `computer_call.actions[]`; you reply with a `computer_call_output` screenshot. It is not available under SIWC plan usage.
- **Gemini:** a `computer_use` tool exists. GA on 2026-10-30 comes from a secondary source only.
- **Input libraries:** official nut.js packages are no longer on public npm (paid private registry). The fork `@nut-tree-fork/nut-js` 4.2.6 (Apache-2.0) was last published March 2025. `robotjs` is 0.9.1 (MIT, Aug 2026).
- **Screenshots:** Electron `desktopCapturer`, or `node-screenshots` 0.2.8.
- **macOS permissions:** Screen Recording and Accessibility are both required. Check with `systemPreferences.getMediaAccessStatus('screen')` and `isTrustedAccessibilityClient(true)`. These grants are tied to the signed app identity.
- **Browser:** `playwright` 1.66.0 (Apache-2.0) over CDP.

**Recommendation:** ship browser automation first. Put desktop control behind a thin interface using `desktopCapturer` plus the nut fork or robotjs.

## 9. Remote access

OSS comparables (Remodex, Codex Remote, CorvusTunnel) use QR pairing with a relay or Tailscale. Several others (Loopsy, Remote Pi) are TLS-only, not end-to-end encrypted.

**Recommendation:** with no hosted backend, run a local HTTP/WebSocket server in a utility process serving a PWA. Pair with a QR code carrying the URL, a one-time token and an X25519 public key. Encrypt at the application layer with `@noble/ciphers` (2.5.0). Let the user bring the transport: Tailscale first, with Cloudflare Tunnel or a self-hostable blind relay as options. Skip WebRTC, which needs signalling and TURN.

## 10. GitHub/GitLab and git

- **GitHub:** `octokit` 5.0.7 and `@octokit/auth-oauth-device` 8.0.5 (MIT). Device flow needs no client secret.
- **GitLab:** `@gitbeaker/rest` 44.1.10 (MIT). GitLab supports the device grant (from memory).
- **CLI reuse:** `gh auth token` and `glab` as zero-setup options.
- **Git:** `simple-git` 4.3.0 wraps the system git, which you need for worktrees and credential helpers. `isomorphic-git` 1.45.7 lacks worktree parity.

**Recommendation:** system git via simple-git or `execFile`. Detect `gh` first, falling back to device flow.

## 11. Document ingestion

- **PDF:** `unpdf` 3.0.0 (MIT) or `pdfjs-dist` 6.5.438.
- **DOCX and Office:** `mammoth` 1.13.1 (BSD-2); `officeparser` 8.9.0 for pptx/xlsx.
- **HTML and URLs:** `defuddle` 0.19.13 or `@mozilla/readability` 0.6.0, with `linkedom` and `turndown` 7.2.5.
- **Chunking:** structure-aware Markdown splitting at roughly 400–800 tokens with 10–15% overlap. Store the heading path and a content hash. `@langchain/textsplitters` is 1.0.2.

**Recommendation:** convert everything to Markdown first. Library choice here is by npm currency, not benchmarked.

## 12. Auto-update, signing, telemetry

- **Packages:** `electron-builder` 26.18.0, `electron-updater` 6.8.11, `@electron/notarize` 3.1.2, `@electron/fuses` 2.1.3, `@sentry/electron` 8.5.0.
- **Updates:** GitHub Releases provider.
- **Signing:** macOS needs Developer ID and notarization. For Windows, Azure Trusted Signing or SignPath's OSS programme (from memory; check eligibility).
- **Packaging gotcha:** main and utility code must be ESM (AI SDK, srt, electron-trpc, pi-ai are ESM-only). `asarUnpack` every native module.

**Recommendation:** electron-builder + electron-updater. Telemetry and crash reports strictly opt-in, off by default, with no prompt content.

## 13. Compaction and memory

- **Anthropic:** server-side compaction `compact_20260112` is the documented primary strategy. Context editing is beta (header `context-management-2025-06-27`) with `clear_tool_uses_20250919` and `clear_thinking_20251015`. The memory tool `memory_20250818` is client-executed. SDK-side `compaction_control` is deprecated.
- **OpenAI:** `context_management` with `compact_threshold` on Responses, plus a stateless compact endpoint.
- **Standards:** Agent Skills (`SKILL.md`, agentskills.io) has about 40 adopters including Codex, Copilot, Cursor and Gemini CLI. AGENTS.md is under the Agentic AI Foundation.

**Recommendation:** keep the full transcript in SQLite as the source of truth. Use provider-native compaction where available and your own summarise-and-continue fallback elsewhere. Back the memory tool with files, load AGENTS.md, and discover skills by loading only frontmatter until one is needed.

## Could not verify

- GitHub's API was blocked here, so there are no changelog checks for better-sqlite3, node-pty, sqlite-vec, Drizzle 1.0 or the sandbox-runtime Windows details.
- Current auth behaviour of Zed, Conductor, Opcode, Crystal and Vibe Kanban.
- xAI's general third-party subscription terms.
- The current state of Anthropic's Agent SDK credit pool for subscribers; secondary sources conflict.
- Gemini computer-use GA status and model IDs.
- Windows OSS signing programme details.

## Sources

- Anthropic: [legal and compliance](https://code.claude.com/docs/en/legal-and-compliance), [computer use tool](https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool.md), [context editing](https://platform.claude.com/docs/en/build-with-claude/context-editing.md), [sandboxing](https://code.claude.com/docs/en/sandboxing), [sandbox-runtime](https://github.com/anthropic-experimental/sandbox-runtime)
- OpenAI: [SIWC for open source](https://developers.openai.com/siwc/token-sharing-open-source), [Codex app-server](https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server), [preview limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations), [SIWC terms](https://openai.com/policies/sign-in-with-chatgpt-terms/), [computer use](https://developers.openai.com/api/docs/guides/tools-computer-use), [compaction](https://developers.openai.com/api/docs/guides/compaction)
- Google, GitHub, xAI: [Gemini CLI terms](https://www.geminicli.com/docs/resources/tos-privacy), [Copilot SDK auth](https://docs.github.com/en/copilot/how-tos/copilot-sdk/auth/authenticate), [Copilot SDK GA](https://github.blog/changelog/2026-06-02-copilot-sdk-is-now-generally-available/), [Grok Build](https://docs.x.ai/build/overview), [Grok in OpenCode](https://x.ai/news/grok-opencode)
- AI SDK: [v7 migration guide](https://ai-sdk.dev/docs/migration-guides/migration-guide-7-0), [reasoning](https://ai-sdk.dev/docs/ai-sdk-core/reasoning), [Grok Build harness](https://ai-sdk.dev/providers/ai-sdk-harnesses/grok-build), [models.dev](https://models.dev/api.json)
- ACP and MCP: [ACP agents](https://agentclientprotocol.com/get-started/agents.md), [ACP registry](https://agentclientprotocol.com/get-started/registry), [MCP authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization.md), [MCP changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog.md), [TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk), [registry aggregators](https://modelcontextprotocol.io/registry/registry-aggregators)
- Electron and Node: [Electron 45](https://www.electronjs.org/blog/electron-45-0), [node:sqlite v24](https://nodejs.org/docs/latest-v24.x/api/sqlite.html), [electron-trpc](https://github.com/jsonnull/electron-trpc), [oRPC Electron adapter](https://orpc.dev/docs/adapters/electron)
- Other: [nut.js "I give up"](https://nutjs.dev/blog/i-give-up), [Remodex](https://github.com/EYHN/remodex), [Agent Skills](https://github.com/agentskills/agentskills), [Agentic AI Foundation](https://openai.com/index/agentic-ai-foundation/), npm registry (`https://registry.npmjs.org/<pkg>`) for all versions
