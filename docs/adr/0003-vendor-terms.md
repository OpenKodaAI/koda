# ADR 0003 — Subscription access and vendor terms

Date: 2026-12-10 · Status: accepted · Review: at the start of M6 and whenever a vendor changes terms

Koda lets people use the plans they already pay for. It does this only through each vendor's own
supported entry point. Sources and dates are in `docs/research/2026-12-tech-stack.md` §2.

| Vendor                     | What their terms allow (as read on 2026-12-10)                                                                                                                                                                                     | What Koda does                                                                                                                                                  |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Anthropic (Claude Pro/Max) | A user may sign in to the unmodified Claude Code binary with their own subscription. Third parties may not offer Claude.ai login, route requests through subscription credentials, or collect, store or intermediate those tokens. | Drives the user's installed official `claude` binary. Never reads its tokens, never performs Anthropic OAuth, never calls usage endpoints with its credentials. |
| OpenAI (ChatGPT plans)     | "Sign in with ChatGPT" documents a path for open-source, locally hosted apps; pooling usage is prohibited.                                                                                                                         | Runs `codex app-server`, which owns the login. A native Sign in with ChatGPT client is a later, separate decision.                                              |
| Google (Gemini)            | The Gemini CLI terms treat third-party access to its services through its OAuth as a violation.                                                                                                                                    | **API key only.** No CLI or subscription runtime for Gemini.                                                                                                    |
| GitHub (Copilot)           | The Copilot SDK supports OAuth/device flow billed to the user's plan.                                                                                                                                                              | Uses the official SDK.                                                                                                                                          |
| xAI (Grok Build)           | Publishes subscription sign-in guides for third-party tools over ACP; no general policy text found.                                                                                                                                | Spawns the CLI over ACP; the CLI owns the login.                                                                                                                |

## Rules

1. Koda never stores, copies, refreshes or forwards a credential that belongs to a vendor CLI.
2. Every subscription runtime is behind its own feature flag, off by default, and is enabled only
   after the user accepts a plain disclosure of what it does and whose terms apply.
3. A shipped `runtimes.json` shipped with each release can disable a runtime when a vendor changes its terms.
4. API-key access must always work on its own; no feature may depend on a subscription runtime.
5. Usage shown for a subscription comes only from what the CLI itself reports; otherwise it is
   shown as unknown.
